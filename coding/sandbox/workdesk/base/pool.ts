import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

export type Sql = PGlite;

export async function openPool(dataDir?: string): Promise<Sql> {
  const sql = dataDir === undefined ? new PGlite() : new PGlite(dataDir);
  const { rows } = await sql.sql<{ ready: boolean }>`select to_regclass('workspace') is not null as ready`;
  if (!rows[0]?.ready) await sql.exec(readFileSync(new URL("./schema/core.sql", import.meta.url), "utf8"));
  return sql;
}
