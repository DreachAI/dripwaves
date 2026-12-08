import { OrderByClauseFactory, ProjectionClauseFactory, WhereClauseFactory } from "./clauseFactory.ts";
import { DialectFactory, type CompiledSql, type DeleteSpec, type InsertSpec, type SelectSpec, type SqlPrimitive, type TableSchema, type UpdateSpec } from "./dialect.ts";
import { SchemaIdentifierGuard } from "./identifierGuard.ts";
import { SequentialParamBinder } from "./paramBinder.ts";

export class FluentSelectBuilder {
  private readonly schema: TableSchema;
  public constructor(schema: TableSchema) { this.schema = schema; }

  public build(spec: SelectSpec): CompiledSql {
    const dialect = new DialectFactory().createPostgres();
    const guard = new SchemaIdentifierGuard(this.schema, dialect);
    const binder = new SequentialParamBinder(dialect);
    const projection = new ProjectionClauseFactory(guard);
    const whereFactory = new WhereClauseFactory(guard, binder);
    const orderFactory = new OrderByClauseFactory(guard);

    const cols = spec.columns ?? this.schema.columns;
    let sql = `SELECT ${projection.compile(cols)} FROM ${guard.quotedTable()} WHERE ${whereFactory.compileWithTenant(spec.workspaceId, spec.where)}`;
    if (spec.orderBy !== undefined && spec.orderBy.length > 0) {
      sql += ` ORDER BY ${orderFactory.compile(spec.orderBy)}`;
    }
    if (spec.limit !== undefined) {
      if (!Number.isSafeInteger(spec.limit) || spec.limit < 0) throw new RangeError("limit must be a non-negative integer");
      sql += ` LIMIT ${binder.bind(spec.limit)}`;
    }
    if (spec.offset !== undefined) {
      if (!Number.isSafeInteger(spec.offset) || spec.offset < 0) throw new RangeError("offset must be a non-negative integer");
      sql += ` OFFSET ${binder.bind(spec.offset)}`;
    }
    return { text: sql, params: binder.snapshot() };
  }
}

export class FluentMutationBuilder {
  private readonly schema: TableSchema;
  public constructor(schema: TableSchema) { this.schema = schema; }

  public buildInsert(spec: InsertSpec): CompiledSql {
    const dialect = new DialectFactory().createPostgres();
    const guard = new SchemaIdentifierGuard(this.schema, dialect);
    const binder = new SequentialParamBinder(dialect);
    const projection = new ProjectionClauseFactory(guard);
    const ws = guard.assertWorkspaceId(spec.workspaceId);
    if (spec.rows.length === 0) throw new RangeError("INSERT requires at least one row");

    const tenantCol = guard.getTenantColumn();
    const extraCols = new Set<string>();
    for (const row of spec.rows) {
      for (const [k, v] of Object.entries(row)) {
        guard.assertColumn(k);
        if (k === tenantCol) {
          if (v !== ws) throw new RangeError("Row tenant column conflicts with workspaceId");
        } else {
          extraCols.add(k);
        }
      }
    }
    const sortedExtra = [...extraCols].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const allCols = [tenantCol, ...sortedExtra];
    const rowSqls = spec.rows.map((row) => {
      const placeholders = allCols.map((col) => {
        if (col === tenantCol) return binder.bind(ws);
        const val: SqlPrimitive = Object.hasOwn(row, col) ? (row[col] ?? null) : null;
        return binder.bind(val);
      });
      return `(${placeholders.join(", ")})`;
    });
    let sql = `INSERT INTO ${guard.quotedTable()} (${projection.compile(allCols)}) VALUES ${rowSqls.join(", ")}`;
    if (spec.onConflictDoNothing !== undefined && spec.onConflictDoNothing.length > 0) {
      sql += ` ON CONFLICT (${projection.compile(spec.onConflictDoNothing)}) DO NOTHING`;
    }
    if (spec.returning !== undefined && spec.returning.length > 0) {
      sql += ` RETURNING ${projection.compile(spec.returning)}`;
    }
    return { text: sql, params: binder.snapshot() };
  }

  public buildUpdate(spec: UpdateSpec): CompiledSql {
    const dialect = new DialectFactory().createPostgres();
    const guard = new SchemaIdentifierGuard(this.schema, dialect);
    const binder = new SequentialParamBinder(dialect);
    const projection = new ProjectionClauseFactory(guard);
    const whereFactory = new WhereClauseFactory(guard, binder);
    const tenantCol = guard.getTenantColumn();
    const keys = Object.keys(spec.set).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (keys.length === 0) throw new RangeError("UPDATE requires at least one column in set");
    const assignments = keys.map((k) => {
      if (k === tenantCol) throw new RangeError("Cannot mutate tenant column in UPDATE");
      const q = guard.assertColumn(k);
      const val: SqlPrimitive = spec.set[k] ?? null;
      return `${q} = ${binder.bind(val)}`;
    });
    let sql = `UPDATE ${guard.quotedTable()} SET ${assignments.join(", ")} WHERE ${whereFactory.compileWithTenant(spec.workspaceId, spec.where)}`;
    if (spec.returning !== undefined && spec.returning.length > 0) {
      sql += ` RETURNING ${projection.compile(spec.returning)}`;
    }
    return { text: sql, params: binder.snapshot() };
  }

  public buildDelete(spec: DeleteSpec): CompiledSql {
    const dialect = new DialectFactory().createPostgres();
    const guard = new SchemaIdentifierGuard(this.schema, dialect);
    const binder = new SequentialParamBinder(dialect);
    const projection = new ProjectionClauseFactory(guard);
    const whereFactory = new WhereClauseFactory(guard, binder);
    let sql = `DELETE FROM ${guard.quotedTable()} WHERE ${whereFactory.compileWithTenant(spec.workspaceId, spec.where)}`;
    if (spec.returning !== undefined && spec.returning.length > 0) {
      sql += ` RETURNING ${projection.compile(spec.returning)}`;
    }
    return { text: sql, params: binder.snapshot() };
  }
}
