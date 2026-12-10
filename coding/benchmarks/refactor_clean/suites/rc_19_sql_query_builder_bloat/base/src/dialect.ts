export type SqlPrimitive = string | number | boolean | null | Date;

export interface TableSchema {
  readonly table: string;
  readonly columns: readonly string[];
  readonly tenantColumn?: string;
}

export type ComparisonOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "like" | "ilike";

export type FilterExpr =
  | { readonly op: ComparisonOp; readonly column: string; readonly value: SqlPrimitive }
  | { readonly op: "is_null" | "is_not_null"; readonly column: string }
  | { readonly op: "in" | "not_in"; readonly column: string; readonly values: readonly SqlPrimitive[] }
  | { readonly op: "and" | "or"; readonly filters: readonly FilterExpr[] }
  | { readonly op: "not"; readonly filter: FilterExpr };

export interface OrderBySpec {
  readonly column: string;
  readonly direction: "asc" | "desc";
  readonly nulls?: "first" | "last";
}

export interface SelectSpec {
  readonly workspaceId: string;
  readonly columns?: readonly string[];
  readonly where?: FilterExpr;
  readonly orderBy?: readonly OrderBySpec[];
  readonly limit?: number;
  readonly offset?: number;
}

export interface InsertSpec {
  readonly workspaceId: string;
  readonly rows: readonly Readonly<Record<string, SqlPrimitive>>[];
  readonly onConflictDoNothing?: readonly string[];
  readonly returning?: readonly string[];
}

export interface UpdateSpec {
  readonly workspaceId: string;
  readonly set: Readonly<Record<string, SqlPrimitive>>;
  readonly where?: FilterExpr;
  readonly returning?: readonly string[];
}

export interface DeleteSpec {
  readonly workspaceId: string;
  readonly where?: FilterExpr;
  readonly returning?: readonly string[];
}

export interface CompiledSql {
  readonly text: string;
  readonly params: readonly SqlPrimitive[];
}

export class PostgresDialectAdapter {
  public quoteIdent(name: string): string {
    return `"${name}"`;
  }

  public placeholder(index: number): string {
    return `$${index}`;
  }
}

export class DialectFactory {
  public createPostgres(): PostgresDialectAdapter {
    return new PostgresDialectAdapter();
  }
}
