import type { ComparisonOp, FilterExpr, OrderBySpec } from "./dialect.ts";
import type { SchemaIdentifierGuard } from "./identifierGuard.ts";
import type { SequentialParamBinder } from "./paramBinder.ts";

const OP_SQL: Readonly<Record<ComparisonOp, string>> = {
  eq: "=", neq: "!=", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "LIKE", ilike: "ILIKE",
};

export class WhereClauseFactory {
  private readonly guard: SchemaIdentifierGuard;
  private readonly binder: SequentialParamBinder;

  public constructor(guard: SchemaIdentifierGuard, binder: SequentialParamBinder) {
    this.guard = guard;
    this.binder = binder;
  }

  public compile(expr: FilterExpr): string {
    switch (expr.op) {
      case "is_null":
        return `${this.guard.assertColumn(expr.column)} IS NULL`;
      case "is_not_null":
        return `${this.guard.assertColumn(expr.column)} IS NOT NULL`;
      case "in":
      case "not_in": {
        const col = this.guard.assertColumn(expr.column);
        if (expr.values.length === 0) return expr.op === "in" ? "FALSE" : "TRUE";
        const placeholders = expr.values.map((v) => this.binder.bind(v)).join(", ");
        return `${col} ${expr.op === "in" ? "IN" : "NOT IN"} (${placeholders})`;
      }
      case "and":
      case "or": {
        if (expr.filters.length === 0) return expr.op === "and" ? "TRUE" : "FALSE";
        const joiner = expr.op === "and" ? " AND " : " OR ";
        return `(${expr.filters.map((f) => this.compile(f)).join(joiner)})`;
      }
      case "not":
        return `NOT (${this.compile(expr.filter)})`;
      default: {
        const col = this.guard.assertColumn(expr.column);
        return `${col} ${OP_SQL[expr.op]} ${this.binder.bind(expr.value)}`;
      }
    }
  }

  public compileWithTenant(workspaceId: string, where?: FilterExpr): string {
    const ws = this.guard.assertWorkspaceId(workspaceId);
    const tenantPred = `${this.guard.quotedTenantColumn()} = ${this.binder.bind(ws)}`;
    if (where === undefined) return tenantPred;
    return `${tenantPred} AND (${this.compile(where)})`;
  }
}

export class OrderByClauseFactory {
  private readonly guard: SchemaIdentifierGuard;
  public constructor(guard: SchemaIdentifierGuard) { this.guard = guard; }

  public compile(specs: readonly OrderBySpec[]): string {
    return specs
      .map((s) => {
        const dir = s.direction === "desc" ? "DESC" : "ASC";
        const nulls = s.nulls === "first" ? " NULLS FIRST" : s.nulls === "last" ? " NULLS LAST" : "";
        return `${this.guard.assertColumn(s.column)} ${dir}${nulls}`;
      })
      .join(", ");
  }
}

export class ProjectionClauseFactory {
  private readonly guard: SchemaIdentifierGuard;
  public constructor(guard: SchemaIdentifierGuard) { this.guard = guard; }

  public compile(columns: readonly string[]): string {
    if (columns.length === 0) throw new RangeError("Column list must be non-empty");
    return columns.map((c) => this.guard.assertColumn(c)).join(", ");
  }
}
