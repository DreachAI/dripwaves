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

/**
 * Naive table storing rows in a Map and performing full filter + sort + slice
 * on every keyset pagination query.
 */
export class KeysetTable {
  private readonly rows = new Map<number, TableRow>();

  constructor(initialRows?: readonly TableRow[]) {
    if (initialRows !== undefined) {
      for (let i = 0; i < initialRows.length; i++) {
        const r = initialRows[i];
        this.rows.set(r.id, r);
      }
    }
  }

  upsert(row: TableRow): void {
    this.rows.set(row.id, row);
  }

  delete(id: number): boolean {
    return this.rows.delete(id);
  }

  queryPage(tenantId: number, cursor: KeysetCursor | null, limit: number): TableRow[] {
    if (limit <= 0) return [];
    const matching: TableRow[] = [];
    for (const row of this.rows.values()) {
      if (row.tenantId !== tenantId) continue;
      if (
        cursor !== null &&
        !(row.score < cursor.score || (row.score === cursor.score && row.id < cursor.id))
      ) {
        continue;
      }
      matching.push(row);
    }
    matching.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.id - a.id;
    });
    return matching.length > limit ? matching.slice(0, limit) : matching;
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
