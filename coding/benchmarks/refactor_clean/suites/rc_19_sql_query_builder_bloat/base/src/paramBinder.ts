import type { PostgresDialectAdapter, SqlPrimitive } from "./dialect.ts";

export class SequentialParamBinder {
  private readonly dialect: PostgresDialectAdapter;
  private readonly values: SqlPrimitive[] = [];

  public constructor(dialect: PostgresDialectAdapter) {
    this.dialect = dialect;
  }

  public bind(value: SqlPrimitive): string {
    this.values.push(value);
    return this.dialect.placeholder(this.values.length);
  }

  public snapshot(): readonly SqlPrimitive[] {
    return [...this.values];
  }
}
