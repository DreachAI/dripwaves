export interface Bm25Document {
  readonly id: number;
  readonly text: string;
}

export interface Bm25Hit {
  readonly id: number;
  readonly score: number;
}

function tokenize(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9]+/g);
  return matches ?? [];
}

interface ParsedDoc {
  readonly id: number;
  readonly length: number;
  readonly tf: Map<string, number>;
}

/**
 * Naive full-corpus scan BM25 search: scans every document on every query,
 * computes document frequencies across all docs, scores all matches, and sorts.
 */
export class Bm25Index {
  private readonly docs: ParsedDoc[];
  private readonly docFreq = new Map<string, number>();
  private readonly k1: number;
  private readonly b: number;
  private readonly avgdl: number;

  constructor(docs: readonly Bm25Document[], k1 = 1.2, b = 0.75) {
    this.k1 = k1;
    this.b = b;
    this.docs = [];
    let totalLen = 0;

    for (let i = 0; i < docs.length; i++) {
      const d = docs[i];
      const tokens = tokenize(d.text);
      const tf = new Map<string, number>();
      for (let j = 0; j < tokens.length; j++) {
        const tok = tokens[j];
        tf.set(tok, (tf.get(tok) ?? 0) + 1);
      }
      for (const term of tf.keys()) {
        this.docFreq.set(term, (this.docFreq.get(term) ?? 0) + 1);
      }
      totalLen += tokens.length;
      this.docs.push({ id: d.id, length: tokens.length, tf });
    }

    this.avgdl = docs.length > 0 ? totalLen / docs.length : 0;
  }

  search(query: string, topK: number): Bm25Hit[] {
    const n = this.docs.length;
    if (n === 0 || this.avgdl === 0 || topK <= 0) return [];

    const rawTerms = tokenize(query);
    if (rawTerms.length === 0) return [];

    const uniqueTerms: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < rawTerms.length; i++) {
      const t = rawTerms[i];
      if (!seen.has(t)) {
        seen.add(t);
        uniqueTerms.push(t);
      }
    }

    const idfs: number[] = new Array<number>(uniqueTerms.length);
    for (let t = 0; t < uniqueTerms.length; t++) {
      const df = this.docFreq.get(uniqueTerms[t]) ?? 0;
      idfs[t] = df > 0 ? Math.log(1 + (n - df + 0.5) / (df + 0.5)) : 0;
    }

    // Naive full-corpus scan to score every doc
    const hits: Bm25Hit[] = [];
    const k1 = this.k1;
    const b = this.b;
    const avgdl = this.avgdl;

    for (let i = 0; i < n; i++) {
      const doc = this.docs[i];
      let score = 0;
      const denomBase = k1 * (1 - b + b * (doc.length / avgdl));
      for (let t = 0; t < uniqueTerms.length; t++) {
        const idf = idfs[t];
        if (idf === 0) continue;
        const tf = doc.tf.get(uniqueTerms[t]) ?? 0;
        if (tf > 0) {
          score += idf * ((tf * (k1 + 1)) / (tf + denomBase));
        }
      }
      if (score > 0) {
        hits.push({ id: doc.id, score });
      }
    }

    hits.sort((a, bHit) => {
      if (bHit.score !== a.score) return bHit.score - a.score;
      return a.id - bHit.id;
    });

    return hits.length > topK ? hits.slice(0, topK) : hits;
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
