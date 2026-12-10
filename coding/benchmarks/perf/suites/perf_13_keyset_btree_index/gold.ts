export interface TableRow {
  readonly id: number;
  readonly tenantId: number;
  readonly score: number;
  readonly payload: string;
}

export interface KeysetCursor {
  readonly score: number;
  readonly id: number;
}

export type TableOp =
  | {
      readonly kind: "query";
      readonly tenantId: number;
      readonly cursor: KeysetCursor | null;
      readonly limit: number;
    }
  | { readonly kind: "upsert"; readonly row: TableRow }
  | { readonly kind: "delete"; readonly id: number };

const CHUNK_TARGET = 128;
const CHUNK_MAX = 256;

/**
 * Compare two rows in descending (score DESC, id DESC) order.
 * Returns < 0 if a comes BEFORE b.
 */
function cmpDesc(scoreA: number, idA: number, scoreB: number, idB: number): number {
  if (scoreA !== scoreB) return scoreB - scoreA;
  return idB - idA;
}

interface LeafChunk {
  rows: TableRow[];
  // Cached first key (largest score/id in this chunk) and last key (smallest score/id)
  firstScore: number;
  firstId: number;
  lastScore: number;
  lastId: number;
}

function makeChunk(rows: TableRow[]): LeafChunk {
  const first = rows[0];
  const last = rows[rows.length - 1];
  return {
    rows,
    firstScore: first.score,
    firstId: first.id,
    lastScore: last.score,
    lastId: last.id,
  };
}

function refreshChunkBounds(chunk: LeafChunk): void {
  const rows = chunk.rows;
  const first = rows[0];
  const last = rows[rows.length - 1];
  chunk.firstScore = first.score;
  chunk.firstId = first.id;
  chunk.lastScore = last.score;
  chunk.lastId = last.id;
}

/**
 * Per-tenant sorted chunked B-tree index supporting O(log N) binary-search
 * insert/delete/keyset-seek and O(limit) sequential page scan.
 */
class TenantSortedIndex {
  chunks: LeafChunk[] = [];

  bulkLoad(rows: TableRow[]): void {
    if (rows.length === 0) return;
    rows.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.id - a.id));
    const chunks: LeafChunk[] = [];
    for (let i = 0; i < rows.length; i += CHUNK_TARGET) {
      const end = i + CHUNK_TARGET < rows.length ? i + CHUNK_TARGET : rows.length;
      chunks.push(makeChunk(rows.slice(i, end)));
    }
    this.chunks = chunks;
  }

  /**
   * Binary search first chunk whose last element is >= target in DESC order
   * (i.e. target could live in or before this chunk).
   */
  private findChunkIdx(score: number, id: number): number {
    const chunks = this.chunks;
    let lo = 0;
    let hi = chunks.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const c = chunks[mid];
      if (cmpDesc(c.lastScore, c.lastId, score, id) < 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  private lowerBoundInChunk(rows: TableRow[], score: number, id: number): number {
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const r = rows[mid];
      if (cmpDesc(r.score, r.id, score, id) < 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  insert(row: TableRow): void {
    const chunks = this.chunks;
    if (chunks.length === 0) {
      chunks.push(makeChunk([row]));
      return;
    }

    const cIdx = this.findChunkIdx(row.score, row.id);
    const chunk = chunks[cIdx];
    const rows = chunk.rows;
    const pos = this.lowerBoundInChunk(rows, row.score, row.id);
    rows.splice(pos, 0, row);

    if (rows.length > CHUNK_MAX) {
      const half = rows.length >>> 1;
      const rightRows = rows.splice(half);
      refreshChunkBounds(chunk);
      chunks.splice(cIdx + 1, 0, makeChunk(rightRows));
    } else {
      refreshChunkBounds(chunk);
    }
  }

  remove(row: TableRow): void {
    const chunks = this.chunks;
    if (chunks.length === 0) return;

    const cIdx = this.findChunkIdx(row.score, row.id);
    const chunk = chunks[cIdx];
    const rows = chunk.rows;
    const pos = this.lowerBoundInChunk(rows, row.score, row.id);
    if (pos < rows.length && rows[pos].id === row.id) {
      rows.splice(pos, 1);
      if (rows.length === 0) {
        chunks.splice(cIdx, 1);
      } else {
        refreshChunkBounds(chunk);
      }
    }
  }

  queryPage(cursor: KeysetCursor | null, limit: number): TableRow[] {
    const chunks = this.chunks;
    const numChunks = chunks.length;
    if (numChunks === 0 || limit <= 0) return [];

    let cIdx = 0;
    let pos = 0;

    if (cursor !== null) {
      cIdx = this.findChunkIdx(cursor.score, cursor.id);
      const chunk = chunks[cIdx];
      // Strictly AFTER cursor in DESC order -> upper_bound(cursor)
      const rows = chunk.rows;
      let lo = 0;
      let hi = rows.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const r = rows[mid];
        if (cmpDesc(r.score, r.id, cursor.score, cursor.id) <= 0) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      pos = lo;
      if (pos >= rows.length) {
        cIdx++;
        pos = 0;
      }
    }

    const out: TableRow[] = [];
    while (cIdx < numChunks && out.length < limit) {
      const rows = chunks[cIdx].rows;
      const avail = rows.length - pos;
      const need = limit - out.length;
      const take = avail < need ? avail : need;
      for (let i = 0; i < take; i++) {
        out.push(rows[pos + i]);
      }
      cIdx++;
      pos = 0;
    }

    return out;
  }
}

export class KeysetTable {
  private readonly byId = new Map<number, TableRow>();
  private readonly byTenant = new Map<number, TenantSortedIndex>();

  constructor(initialRows?: readonly TableRow[]) {
    if (initialRows !== undefined && initialRows.length > 0) {
      // Deduplicate by id preserving last-write-wins (same as Map.set loop)
      for (let i = 0; i < initialRows.length; i++) {
        const r = initialRows[i];
        this.byId.set(r.id, r);
      }
      const grouped = new Map<number, TableRow[]>();
      for (const r of this.byId.values()) {
        let list = grouped.get(r.tenantId);
        if (list === undefined) {
          list = [r];
          grouped.set(r.tenantId, list);
        } else {
          list.push(r);
        }
      }
      for (const [tid, list] of grouped) {
        const idx = new TenantSortedIndex();
        idx.bulkLoad(list);
        this.byTenant.set(tid, idx);
      }
    }
  }

  upsert(row: TableRow): void {
    const prev = this.byId.get(row.id);
    if (prev !== undefined) {
      if (prev.tenantId === row.tenantId && prev.score === row.score) {
        // Same key position: update in-place via remove+insert or direct slot replace
        const tIdx = this.byTenant.get(prev.tenantId);
        if (tIdx !== undefined) {
          tIdx.remove(prev);
          tIdx.insert(row);
        }
        this.byId.set(row.id, row);
        return;
      }
      const oldIdx = this.byTenant.get(prev.tenantId);
      if (oldIdx !== undefined) oldIdx.remove(prev);
    }

    this.byId.set(row.id, row);
    let tIdx = this.byTenant.get(row.tenantId);
    if (tIdx === undefined) {
      tIdx = new TenantSortedIndex();
      this.byTenant.set(row.tenantId, tIdx);
    }
    tIdx.insert(row);
  }

  delete(id: number): boolean {
    const prev = this.byId.get(id);
    if (prev === undefined) return false;
    this.byId.delete(id);
    const tIdx = this.byTenant.get(prev.tenantId);
    if (tIdx !== undefined) tIdx.remove(prev);
    return true;
  }

  queryPage(tenantId: number, cursor: KeysetCursor | null, limit: number): TableRow[] {
    const tIdx = this.byTenant.get(tenantId);
    if (tIdx === undefined) return [];
    return tIdx.queryPage(cursor, limit);
  }
}

export function runKeysetWorkload(
  initialRows: readonly TableRow[],
  ops: readonly TableOp[]
): TableRow[][] {
  const table = new KeysetTable(initialRows);
  const pages: TableRow[][] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op.kind === "query") {
      pages.push(table.queryPage(op.tenantId, op.cursor, op.limit));
    } else if (op.kind === "upsert") {
      table.upsert(op.row);
    } else {
      table.delete(op.id);
    }
  }
  return pages;
}
