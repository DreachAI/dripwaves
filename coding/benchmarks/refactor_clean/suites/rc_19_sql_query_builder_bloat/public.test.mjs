import test from "node:test";
import assert from "node:assert/strict";
import { buildDeleteQuery, buildInsertQuery, buildSelectQuery, buildUpdateQuery } from "./src/index.ts";

const schema = {
  table: "jobs",
  columns: ["id", "title", "status", "priority", "deleted_at"],
};

test("builds parameterized SELECT with mandatory workspace_id predicate and ordering", () => {
  const q = buildSelectQuery(schema, {
    workspaceId: "ws_42",
    columns: ["id", "title"],
    where: {
      op: "or",
      filters: [
        { op: "eq", column: "status", value: "open" },
        { op: "gte", column: "priority", value: 5 },
      ],
    },
    orderBy: [{ column: "priority", direction: "desc", nulls: "last" }],
    limit: 25,
    offset: 50,
  });
  assert.equal(
    q.text,
    'SELECT "id", "title" FROM "jobs" WHERE "workspace_id" = $1 AND (("status" = $2 OR "priority" >= $3)) ORDER BY "priority" DESC NULLS LAST LIMIT $4 OFFSET $5',
  );
  assert.deepEqual(q.params, ["ws_42", "open", 5, 25, 50]);
});

test("builds batch INSERT injecting workspace_id and ON CONFLICT / RETURNING", () => {
  const q = buildInsertQuery(schema, {
    workspaceId: "ws_1",
    rows: [
      { id: "j1", title: "Eng" },
      { id: "j2", title: "PM", priority: 3 },
    ],
    onConflictDoNothing: ["workspace_id", "id"],
    returning: ["id"],
  });
  assert.equal(
    q.text,
    'INSERT INTO "jobs" ("workspace_id", "id", "priority", "title") VALUES ($1, $2, $3, $4), ($5, $6, $7, $8) ON CONFLICT ("workspace_id", "id") DO NOTHING RETURNING "id"',
  );
  assert.deepEqual(q.params, ["ws_1", "j1", null, "Eng", "ws_1", "j2", 3, "PM"]);
});

test("builds UPDATE and DELETE with exact sequential parameter numbering", () => {
  const upd = buildUpdateQuery(schema, {
    workspaceId: "ws_9",
    set: { title: "Staff", status: "closed" },
    where: { op: "eq", column: "id", value: "j9" },
    returning: ["id", "status"],
  });
  assert.equal(
    upd.text,
    'UPDATE "jobs" SET "status" = $1, "title" = $2 WHERE "workspace_id" = $3 AND ("id" = $4) RETURNING "id", "status"',
  );
  assert.deepEqual(upd.params, ["closed", "Staff", "ws_9", "j9"]);

  const del = buildDeleteQuery(schema, {
    workspaceId: "ws_9",
    where: { op: "is_not_null", column: "deleted_at" },
  });
  assert.equal(
    del.text,
    'DELETE FROM "jobs" WHERE "workspace_id" = $1 AND ("deleted_at" IS NOT NULL)',
  );
  assert.deepEqual(del.params, ["ws_9"]);
});
