export interface Bm25Document {
  readonly id: number;
  readonly text: string;
}

export interface Bm25Hit {
  readonly id: number;
  readonly score: number;
}

interface PostingList {
  readonly docIndices: Int32Array; // sorted ascending doc indices [0..N-1]
  readonly tfs: Uint16Array;
  readonly idf: number;
  readonly maxScore: number; // exact upper bound across all docs in this list (for WAND)
}

interface Cursor {
  readonly docIndices: Int32Array;
  readonly tfs: Uint16Array;
  readonly len: number;
  readonly idf: number;
  readonly maxScore: number;
  pos: number;
  curDoc: number;
}

const INF_DOC = 0x7fffffff;

function isAlphaNum(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

/**
 * Extract lowercase ASCII alphanumeric tokens with zero regex overhead.
 */
function scanTokens(text: string, onToken: (tok: string) => void): void {
  const n = text.length;
  let i = 0;
  while (i < n) {
    while (i < n && !isAlphaNum(text.charCodeAt(i))) i++;
    if (i >= n) break;
    const start = i;
    let hasUpper = false;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (!isAlphaNum(c)) break;
      if (c >= 65 && c <= 90) hasUpper = true;
      i++;
    }
    const slice = text.slice(start, i);
    onToken(hasUpper ? slice.toLowerCase() : slice);
  }
}

/**
 * Advance cursor using exponential galloping + binary search to first index with docIndices[pos] >= target.
 */
function advanceTo(cursor: Cursor, target: number): void {
  const arr = cursor.docIndices;
  const len = cursor.len;
  let lo = cursor.pos;
  if (lo >= len) {
    cursor.curDoc = INF_DOC;
    return;
  }
  if (arr[lo] >= target) {
    cursor.curDoc = arr[lo];
    return;
  }

  // Exponential gallop
  let step = 1;
  let hi = lo + 1;
  while (hi < len && arr[hi] < target) {
    lo = hi;
    step <<= 1;
    hi = lo + step;
  }
  if (hi > len) hi = len;

  // Binary search in (lo, hi)
  let left = lo + 1;
  let right = hi;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (arr[mid] < target) {
      left = mid + 1;
    } else {
      right = mid;
    }
  }

  cursor.pos = left;
  cursor.curDoc = left < len ? arr[left] : INF_DOC;
}

/**
 * Inverted index with typed-array postings, WAND upper-bound pruning,
 * galloping skip search, and fixed-size top-K min-heap.
 */
export class Bm25Index {
  private readonly docIds: Int32Array;
  private readonly denomBase: Float64Array;
  private readonly postings = new Map<string, PostingList>();
  private readonly k1Plus1: number;
  private readonly docCount: number;
  private readonly avgdl: number;

  constructor(docs: readonly Bm25Document[], k1 = 1.2, b = 0.75) {
    const n = docs.length;
    this.docCount = n;
    this.k1Plus1 = k1 + 1;
    this.docIds = new Int32Array(n);
    const docLens = new Int32Array(n);
    this.denomBase = new Float64Array(n);

    if (n === 0) {
      this.avgdl = 0;
      return;
    }

    // Temporary postings accumulators
    const rawDocs = new Map<string, number[]>();
    const rawTfs = new Map<string, number[]>();
    const localCounts = new Map<string, number>();

    let totalLen = 0;
    for (let docIdx = 0; docIdx < n; docIdx++) {
      const d = docs[docIdx];
      this.docIds[docIdx] = d.id;
      localCounts.clear();
      let len = 0;
      scanTokens(d.text, (tok) => {
        len++;
        localCounts.set(tok, (localCounts.get(tok) ?? 0) + 1);
      });
      docLens[docIdx] = len;
      totalLen += len;

      for (const [term, tf] of localCounts) {
        let dList = rawDocs.get(term);
        let tList = rawTfs.get(term);
        if (dList === undefined || tList === undefined) {
          dList = [docIdx];
          tList = [tf];
          rawDocs.set(term, dList);
          rawTfs.set(term, tList);
        } else {
          dList.push(docIdx);
          tList.push(tf);
        }
      }
    }

    const avgdl = totalLen / n;
    this.avgdl = avgdl;
    if (avgdl === 0) return;

    const k1OneMinusB = k1 * (1 - b);
    const k1BOverAvg = (k1 * b) / avgdl;
    for (let i = 0; i < n; i++) {
      this.denomBase[i] = k1OneMinusB + k1BOverAvg * docLens[i];
    }

    const k1Plus1 = this.k1Plus1;
    for (const [term, dList] of rawDocs) {
      const tList = rawTfs.get(term) ?? [];
      const df = dList.length;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      const docIndices = new Int32Array(df);
      const tfs = new Uint16Array(df);
      let maxScore = 0;

      for (let i = 0; i < df; i++) {
        const idx = dList[i];
        const tf = tList[i];
        docIndices[i] = idx;
        tfs[i] = tf;
        const sc = idf * ((tf * k1Plus1) / (tf + this.denomBase[idx]));
        if (sc > maxScore) maxScore = sc;
      }

      this.postings.set(term, { docIndices, tfs, idf, maxScore });
    }
  }

  search(query: string, topK: number): Bm25Hit[] {
    if (this.docCount === 0 || this.avgdl === 0 || topK <= 0) return [];

    const seen = new Set<string>();
    const cursors: Cursor[] = [];
    scanTokens(query, (tok) => {
      if (seen.has(tok)) return;
      seen.add(tok);
      const pl = this.postings.get(tok);
      if (pl !== undefined && pl.docIndices.length > 0) {
        cursors.push({
          docIndices: pl.docIndices,
          tfs: pl.tfs,
          len: pl.docIndices.length,
          idf: pl.idf,
          maxScore: pl.maxScore,
          pos: 0,
          curDoc: pl.docIndices[0],
        });
      }
    });

    const numTerms = cursors.length;
    if (numTerms === 0) return [];

    // Fixed-size top-K min-heap (smallest score at root; tie-break largest docId at root)
    const heapScores = new Float64Array(topK);
    const heapDocIds = new Int32Array(topK);
    let heapSize = 0;

    const heapBetter = (sA: number, idA: number, sB: number, idB: number): boolean => {
      return sA > sB || (sA === sB && idA < idB);
    };

    const pushHeap = (score: number, docId: number): void => {
      if (heapSize < topK) {
        let i = heapSize++;
        heapScores[i] = score;
        heapDocIds[i] = docId;
        while (i > 0) {
          const parent = (i - 1) >>> 1;
          if (!heapBetter(heapScores[parent], heapDocIds[parent], heapScores[i], heapDocIds[i])) {
            break;
          }
          const ts = heapScores[parent];
          const ti = heapDocIds[parent];
          heapScores[parent] = heapScores[i];
          heapDocIds[parent] = heapDocIds[i];
          heapScores[i] = ts;
          heapDocIds[i] = ti;
          i = parent;
        }
      } else if (heapBetter(score, docId, heapScores[0], heapDocIds[0])) {
        heapScores[0] = score;
        heapDocIds[0] = docId;
        let i = 0;
        while (true) {
          const left = (i << 1) + 1;
          const right = left + 1;
          let worst = i;
          if (left < heapSize && heapBetter(heapScores[worst], heapDocIds[worst], heapScores[left], heapDocIds[left])) {
            worst = left;
          }
          if (right < heapSize && heapBetter(heapScores[worst], heapDocIds[worst], heapScores[right], heapDocIds[right])) {
            worst = right;
          }
          if (worst === i) break;
          const ts = heapScores[i];
          const ti = heapDocIds[i];
          heapScores[i] = heapScores[worst];
          heapDocIds[i] = heapDocIds[worst];
          heapScores[worst] = ts;
          heapDocIds[worst] = ti;
          i = worst;
        }
      }
    };

    const k1Plus1 = this.k1Plus1;
    const denomBase = this.denomBase;
    const docIds = this.docIds;

    // Single-term fast path
    if (numTerms === 1) {
      const c = cursors[0];
      const arr = c.docIndices;
      const tfs = c.tfs;
      const idf = c.idf;
      const len = c.len;
      for (let i = 0; i < len; i++) {
        const dIdx = arr[i];
        const tf = tfs[i];
        const sc = idf * ((tf * k1Plus1) / (tf + denomBase[dIdx]));
        pushHeap(sc, docIds[dIdx]);
      }
    } else {
      // WAND (Weak AND) traversal with insertion-sorted active cursors
      let threshold = 0;
      const EPS = 1e-12;

      while (true) {
        // Insertion sort cursors by curDoc ascending (small numTerms, typically 2..8)
        for (let i = 1; i < numTerms; i++) {
          const key = cursors[i];
          const keyDoc = key.curDoc;
          let j = i - 1;
          while (j >= 0 && cursors[j].curDoc > keyDoc) {
            cursors[j + 1] = cursors[j];
            j--;
          }
          cursors[j + 1] = key;
        }

        if (cursors[0].curDoc === INF_DOC) break;

        // Find pivot term where cumulative upper-bound score >= threshold
        let upperSum = 0;
        let pivotIdx = -1;
        for (let i = 0; i < numTerms; i++) {
          if (cursors[i].curDoc === INF_DOC) break;
          upperSum += cursors[i].maxScore;
          if (heapSize < topK || upperSum + EPS >= threshold) {
            pivotIdx = i;
            break;
          }
        }

        if (pivotIdx === -1) break;

        const pivotDoc = cursors[pivotIdx].curDoc;
        if (pivotDoc === INF_DOC) break;

        if (cursors[0].curDoc === pivotDoc) {
          // Evaluate pivotDoc across all cursors currently positioned at pivotDoc
          let score = 0;
          const db = denomBase[pivotDoc];
          for (let i = 0; i < numTerms && cursors[i].curDoc === pivotDoc; i++) {
            const c = cursors[i];
            const tf = c.tfs[c.pos];
            score += c.idf * ((tf * k1Plus1) / (tf + db));
            c.pos++;
            c.curDoc = c.pos < c.len ? c.docIndices[c.pos] : INF_DOC;
          }
          pushHeap(score, docIds[pivotDoc]);
          if (heapSize === topK) {
            threshold = heapScores[0];
          }
        } else {
          // Advance all cursors before pivot to pivotDoc
          for (let i = 0; i < pivotIdx; i++) {
            if (cursors[i].curDoc < pivotDoc) {
              advanceTo(cursors[i], pivotDoc);
            }
          }
        }
      }
    }

    // Extract sorted descending from min-heap
    const out = new Array<Bm25Hit>(heapSize);
    for (let i = 0; i < heapSize; i++) {
      out[i] = { id: heapDocIds[i], score: heapScores[i] };
    }
    out.sort((a, bHit) => {
      if (bHit.score !== a.score) return bHit.score - a.score;
      return a.id - bHit.id;
    });
    return out;
  }
}

export function runBm25Queries(
  docs: readonly Bm25Document[],
  queries: readonly string[],
  topK: number
): Bm25Hit[][] {
  const index = new Bm25Index(docs);
  const results = new Array<Bm25Hit[]>(queries.length);
  for (let i = 0; i < queries.length; i++) {
    results[i] = index.search(queries[i], topK);
  }
  return results;
}
