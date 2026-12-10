import type { ComparisonOp, FilterExpr, SqlPrimitive, TableSchema } from "./index.ts";

const IDENT = /^[a-z_][a-z0-9_]*$/;
const OPS: Readonly<Record<ComparisonOp, string>> = {
  eq: "=", neq: "!=", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "LIKE", ilike: "ILIKE",
};

export interface QueryContext {
  readonly tableSql: string;
  readonly tenantCol: string;
  readonly params: SqlPrimitive[];
  bind(value: SqlPrimitive): string;
  col(name: string): string;
  colList(names: readonly string[]): string;
  whereTenant(workspaceId: string, where?: FilterExpr): string;
}

export function createContext(schema: TableSchema): QueryContext {
  if (!IDENT.test(schema.table)) throw new RangeError(`Invalid table identifier: ${schema.table}`);
  const tenantCol = schema.tenantColumn ?? "workspace_id";
  if (!IDENT.test(tenantCol)) throw new RangeError(`Invalid tenant column: ${tenantCol}`);
  if (schema.columns.length === 0) throw new RangeError("Table schema must declare at least one column");
  const allowed = new Set<string>([tenantCol]);
  for (const c of schema.columns) {
    if (!IDENT.test(c)) throw new RangeError(`Invalid column identifier: ${c}`);
    allowed.add(c);
  }
  const params: SqlPrimitive[] = [];
  const bind = (value: SqlPrimitive): string => { params.push(value); return `$${params.length}`; };
  const col = (name: string): string => {
    if (!allowed.has(name)) throw new RangeError(`Column not in schema allowlist: ${name}`);
    return `"${name}"`;
  };
  const colList = (names: readonly string[]): string => {
    if (names.length === 0) throw new RangeError("Column list must be non-empty");
    return names.map(col).join(", ");
  };
  const compileFilter = (expr: FilterExpr): string => {
    switch (expr.op) {
      case "is_null": return `${col(expr.column)} IS NULL`;
      case "is_not_null": return `${col(expr.column)} IS NOT NULL`;
      case "in":
      case "not_in": {
        const c = col(expr.column);
        if (expr.values.length === 0) return expr.op === "in" ? "FALSE" : "TRUE";
        return `${c} ${expr.op === "in" ? "IN" : "NOT IN"} (${expr.values.map(bind).join(", ")})`;
      }
      case "and":
      case "or": {
        if (expr.filters.length === 0) return expr.op === "and" ? "TRUE" : "FALSE";
        return `(${expr.filters.map(compileFilter).join(expr.op === "and" ? " AND " : " OR ")})`;
      }
      case "not": return `NOT (${compileFilter(expr.filter)})`;
      default: return `${col(expr.column)} ${OPS[expr.op]} ${bind(expr.value)}`;
    }
  };
  const whereTenant = (workspaceId: string, where?: FilterExpr): string => {
    if (!workspaceId.trim()) throw new RangeError("workspaceId is required");
    const base = `"${tenantCol}" = ${bind(workspaceId)}`;
    return where ? `${base} AND (${compileFilter(where)})` : base;
  };
  return { tableSql: `"${schema.table}"`, tenantCol, params, bind, col, colList, whereTenant };
}
