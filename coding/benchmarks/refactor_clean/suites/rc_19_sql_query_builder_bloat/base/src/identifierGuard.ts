import type { PostgresDialectAdapter, TableSchema } from "./dialect.ts";

const IDENT_RE = /^[a-z_][a-z0-9_]*$/;

export class SchemaIdentifierGuard {
  private readonly table: string;
  private readonly tenantColumn: string;
  private readonly allowedColumns: ReadonlySet<string>;
  private readonly dialect: PostgresDialectAdapter;

  public constructor(schema: TableSchema, dialect: PostgresDialectAdapter) {
    if (!IDENT_RE.test(schema.table)) throw new RangeError(`Invalid table identifier: ${schema.table}`);
    const tenantCol = schema.tenantColumn ?? "workspace_id";
    if (!IDENT_RE.test(tenantCol)) throw new RangeError(`Invalid tenant column: ${tenantCol}`);
    if (schema.columns.length === 0) throw new RangeError("Table schema must declare at least one column");
    const cols = new Set<string>([tenantCol]);
    for (const col of schema.columns) {
      if (!IDENT_RE.test(col)) throw new RangeError(`Invalid column identifier: ${col}`);
      cols.add(col);
    }
    this.table = schema.table;
    this.tenantColumn = tenantCol;
    this.allowedColumns = cols;
    this.dialect = dialect;
  }

  public getTenantColumn(): string { return this.tenantColumn; }
  public quotedTable(): string { return this.dialect.quoteIdent(this.table); }
  public quotedTenantColumn(): string { return this.dialect.quoteIdent(this.tenantColumn); }

  public assertColumn(col: string): string {
    if (!this.allowedColumns.has(col)) throw new RangeError(`Column not in schema allowlist: ${col}`);
    return this.dialect.quoteIdent(col);
  }

  public assertWorkspaceId(workspaceId: string): string {
    if (workspaceId.trim().length === 0) throw new RangeError("workspaceId is required");
    return workspaceId;
  }
}
