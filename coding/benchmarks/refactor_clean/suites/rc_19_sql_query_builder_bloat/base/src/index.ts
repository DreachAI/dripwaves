import { FluentMutationBuilder, FluentSelectBuilder } from "./builders.ts";
import type {
  ComparisonOp,
  CompiledSql,
  DeleteSpec,
  FilterExpr,
  InsertSpec,
  OrderBySpec,
  SelectSpec,
  SqlPrimitive,
  TableSchema,
  UpdateSpec,
} from "./dialect.ts";

export type {
  ComparisonOp,
  CompiledSql,
  DeleteSpec,
  FilterExpr,
  InsertSpec,
  OrderBySpec,
  SelectSpec,
  SqlPrimitive,
  TableSchema,
  UpdateSpec,
};

export function buildSelectQuery(schema: TableSchema, spec: SelectSpec): CompiledSql {
  return new FluentSelectBuilder(schema).build(spec);
}

export function buildInsertQuery(schema: TableSchema, spec: InsertSpec): CompiledSql {
  return new FluentMutationBuilder(schema).buildInsert(spec);
}

export function buildUpdateQuery(schema: TableSchema, spec: UpdateSpec): CompiledSql {
  return new FluentMutationBuilder(schema).buildUpdate(spec);
}

export function buildDeleteQuery(schema: TableSchema, spec: DeleteSpec): CompiledSql {
  return new FluentMutationBuilder(schema).buildDelete(spec);
}
