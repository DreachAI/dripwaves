import test from "node:test";
import assert from "node:assert/strict";
import { buildDeleteQuery, buildInsertQuery, buildSelectQuery, buildUpdateQuery } from "./src/index.ts";

const schema = {
  table: "candidates",
  columns: ["id", "email", "stage", "score", "archived_at"],
};

test("handles empty IN/NOT IN, empty AND/OR, NOT, and IS NULL without invalid SQL or wasted params", () => {
  const q = buildSelectQuery(schema, {
    workspaceId: "ws_1",
    where: {
      op: "and",
      filters: [
        { op: "in", column: "stage", values: [] },
        { op: "not_in", column: "id", values: [] },
        { op: "and", filters: [] },
        { op: "or", filters: [] },
        { op: "not", filter: { op: "is_null", column: "archived_at" } },
        { op: "in", column: "stage", values: ["screen", "onsite"] },
      ],
    },
  });
  assert.equal(
    q.text,
    'SELECT "id", "email", "stage", "score", "archived_at" FROM "candidates" WHERE "workspace_id" = $1 AND ((FALSE AND TRUE AND TRUE AND FALSE AND NOT ("archived_at" IS NULL) AND "stage" IN ($2, $3)))',
  );
  assert.deepEqual(q.params, ["ws_1", "screen", "onsite"]);
});

test("blocks SQL injection identifiers, unallowlisted columns, and tenant column tampering", () => {
  assert.throws(() => buildSelectQuery({ table: "jobs; DROP TABLE users--", columns: ["id"] }, { workspaceId: "ws" }), RangeError);
  assert.throws(() => buildSelectQuery(schema, { workspaceId: "ws", columns: ["id", "password_hash"] }), RangeError);
  assert.throws(() => buildSelectQuery(schema, { workspaceId: "ws", orderBy: [{ column: "1; DROP TABLE", direction: "asc" }] }), RangeError);
  assert.throws(() => buildSelectQuery(schema, { workspaceId: "  " }), RangeError);
  assert.throws(
    () => buildInsertQuery(schema, { workspaceId: "ws_a", rows: [{ id: "1", workspace_id: "ws_b" }] }),
    RangeError,
  );
  assert.throws(
    () => buildUpdateQuery(schema, { workspaceId: "ws_a", set: { workspace_id: "ws_b" } }),
    RangeError,
  );
});

test("accepts matching workspace_id in INSERT row without duplicating column and supports custom tenantColumn", () => {
  const customSchema = { table: "events", columns: ["id", "name"], tenantColumn: "tenant_id" };
  const ins = buildInsertQuery(customSchema, {
    workspaceId: "t_1",
    rows: [{ tenant_id: "t_1", id: "e1", name: "click" }],
  });
  assert.equal(ins.text, 'INSERT INTO "events" ("tenant_id", "id", "name") VALUES ($1, $2, $3)');
  assert.deepEqual(ins.params, ["t_1", "e1", "click"]);

  const del = buildDeleteQuery(customSchema, { workspaceId: "t_1" });
  assert.equal(del.text, 'DELETE FROM "events" WHERE "tenant_id" = $1');
  assert.deepEqual(del.params, ["t_1"]);
});

test("validates negative/non-integer limit/offset, empty rows, and empty update set", () => {
  assert.throws(() => buildSelectQuery(schema, { workspaceId: "ws", limit: -1 }), RangeError);
  assert.throws(() => buildSelectQuery(schema, { workspaceId: "ws", offset: 1.5 }), RangeError);
  assert.throws(() => buildSelectQuery(schema, { workspaceId: "ws", columns: [] }), RangeError);
  assert.throws(() => buildInsertQuery(schema, { workspaceId: "ws", rows: [] }), RangeError);
  assert.throws(() => buildUpdateQuery(schema, { workspaceId: "ws", set: {} }), RangeError);
});
