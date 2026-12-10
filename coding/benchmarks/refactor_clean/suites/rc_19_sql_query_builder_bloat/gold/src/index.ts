import { createContext } from "./where.ts";

export type SqlPrimitive = string | number | boolean | null | Date;
export interface TableSchema { readonly table: string; readonly columns: readonly string[]; readonly tenantColumn?: string }
export type ComparisonOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "like" | "ilike";
export type FilterExpr =
  | { readonly op: ComparisonOp; readonly column: string; readonly value: SqlPrimitive }
  | { readonly op: "is_null" | "is_not_null"; readonly column: string }
  | { readonly op: "in" | "not_in"; readonly column: string; readonly values: readonly SqlPrimitive[] }
  | { readonly op: "and" | "or"; readonly filters: readonly FilterExpr[] }
  | { readonly op: "not"; readonly filter: FilterExpr };
export interface OrderBySpec { readonly column: string; readonly direction: "asc" | "desc"; readonly nulls?: "first" | "last" }
export interface SelectSpec { readonly workspaceId: string; readonly columns?: readonly string[]; readonly where?: FilterExpr; readonly orderBy?: readonly OrderBySpec[]; readonly limit?: number; readonly offset?: number }
export interface InsertSpec { readonly workspaceId: string; readonly rows: readonly Readonly<Record<string, SqlPrimitive>>[]; readonly onConflictDoNothing?: readonly string[]; readonly returning?: readonly string[] }
export interface UpdateSpec { readonly workspaceId: string; readonly set: Readonly<Record<string, SqlPrimitive>>; readonly where?: FilterExpr; readonly returning?: readonly string[] }
export interface DeleteSpec { readonly workspaceId: string; readonly where?: FilterExpr; readonly returning?: readonly string[] }
export interface CompiledSql { readonly text: string; readonly params: readonly SqlPrimitive[] }

const cmpLex = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function buildSelectQuery(schema: TableSchema, spec: SelectSpec): CompiledSql {
  const ctx = createContext(schema);
  let sql = `SELECT ${ctx.colList(spec.columns ?? schema.columns)} FROM ${ctx.tableSql} WHERE ${ctx.whereTenant(spec.workspaceId, spec.where)}`;
  if (spec.orderBy?.length) {
    sql += ` ORDER BY ${spec.orderBy.map((o) => `${ctx.col(o.column)} ${o.direction === "desc" ? "DESC" : "ASC"}${o.nulls === "first" ? " NULLS FIRST" : o.nulls === "last" ? " NULLS LAST" : ""}`).join(", ")}`;
  }
  if (spec.limit !== undefined) {
    if (!Number.isSafeInteger(spec.limit) || spec.limit < 0) throw new RangeError("limit must be a non-negative integer");
    sql += ` LIMIT ${ctx.bind(spec.limit)}`;
  }
  if (spec.offset !== undefined) {
    if (!Number.isSafeInteger(spec.offset) || spec.offset < 0) throw new RangeError("offset must be a non-negative integer");
    sql += ` OFFSET ${ctx.bind(spec.offset)}`;
  }
  return { text: sql, params: ctx.params };
}

export function buildInsertQuery(schema: TableSchema, spec: InsertSpec): CompiledSql {
  const ctx = createContext(schema);
  if (!spec.workspaceId.trim()) throw new RangeError("workspaceId is required");
  if (spec.rows.length === 0) throw new RangeError("INSERT requires at least one row");
  const extras = new Set<string>();
  for (const row of spec.rows) {
    for (const [k, v] of Object.entries(row)) {
      ctx.col(k);
      if (k === ctx.tenantCol) {
        if (v !== spec.workspaceId) throw new RangeError("Row tenant column conflicts with workspaceId");
      } else {
        extras.add(k);
      }
    }
  }
  const cols = [ctx.tenantCol, ...[...extras].sort(cmpLex)];
  const values = spec.rows
    .map((row) => `(${cols.map((c) => ctx.bind(c === ctx.tenantCol ? spec.workspaceId : Object.hasOwn(row, c) ? (row[c] ?? null) : null)).join(", ")})`)
    .join(", ");
  let sql = `INSERT INTO ${ctx.tableSql} (${ctx.colList(cols)}) VALUES ${values}`;
  if (spec.onConflictDoNothing?.length) sql += ` ON CONFLICT (${ctx.colList(spec.onConflictDoNothing)}) DO NOTHING`;
  if (spec.returning?.length) sql += ` RETURNING ${ctx.colList(spec.returning)}`;
  return { text: sql, params: ctx.params };
}

export function buildUpdateQuery(schema: TableSchema, spec: UpdateSpec): CompiledSql {
  const ctx = createContext(schema);
  const keys = Object.keys(spec.set).sort(cmpLex);
  if (keys.length === 0) throw new RangeError("UPDATE requires at least one column in set");
  const setSql = keys
    .map((k) => {
      if (k === ctx.tenantCol) throw new RangeError("Cannot mutate tenant column in UPDATE");
      return `${ctx.col(k)} = ${ctx.bind(spec.set[k] ?? null)}`;
    })
    .join(", ");
  let sql = `UPDATE ${ctx.tableSql} SET ${setSql} WHERE ${ctx.whereTenant(spec.workspaceId, spec.where)}`;
  if (spec.returning?.length) sql += ` RETURNING ${ctx.colList(spec.returning)}`;
  return { text: sql, params: ctx.params };
}

export function buildDeleteQuery(schema: TableSchema, spec: DeleteSpec): CompiledSql {
  const ctx = createContext(schema);
  let sql = `DELETE FROM ${ctx.tableSql} WHERE ${ctx.whereTenant(spec.workspaceId, spec.where)}`;
  if (spec.returning?.length) sql += ` RETURNING ${ctx.colList(spec.returning)}`;
  return { text: sql, params: ctx.params };
}
