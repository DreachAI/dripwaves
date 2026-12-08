import test from "node:test";
import assert from "node:assert/strict";
import { compactEvents, createEventCompactor } from "./src/index.ts";

test("compacts out-of-order upserts and patches with null-key deletion", () => {
  const report = compactEvents([
    { eventId: "e2", workspaceId: "ws_1", entityId: "u1", seq: 2, timestampMs: 200, kind: "patch", payload: { role: "admin", temp: null } },
    { eventId: "e1", workspaceId: "ws_1", entityId: "u1", seq: 1, timestampMs: 100, kind: "upsert", payload: { name: "Ada", role: "user", temp: 1 } },
  ]);
  assert.equal(report.entities.length, 1);
  assert.deepEqual(report.entities[0], {
    workspaceId: "ws_1",
    entityId: "u1",
    deleted: false,
    versionSeq: 2,
    updatedAtMs: 200,
    data: { name: "Ada", role: "admin" },
  });
});

test("deduplicates exact replays and rejects conflicting eventIds", () => {
  const c = createEventCompactor();
  assert.equal(c.ingest({ eventId: "e1", workspaceId: "ws_1", entityId: "u1", seq: 1, timestampMs: 10, kind: "upsert", payload: { a: 1, b: 2 } }), "accepted");
  assert.equal(c.ingest({ eventId: "e1", workspaceId: "ws_1", entityId: "u1", seq: 1, timestampMs: 10, kind: "upsert", payload: { b: 2, a: 1 } }), "duplicate");
  assert.equal(c.ingest({ eventId: "e1", workspaceId: "ws_1", entityId: "u1", seq: 1, timestampMs: 10, kind: "upsert", payload: { a: 99 } }), "conflict");
  const snap = c.snapshot();
  assert.equal(snap.stats.duplicatesDropped, 1);
  assert.equal(snap.stats.conflictsRejected, 1);
  assert.deepEqual(snap.entities[0].data, { a: 1, b: 2 });
});

test("late-arriving older events do not resurrect a tombstoned entity", () => {
  const report = compactEvents(
    [
      { eventId: "e3", workspaceId: "ws_1", entityId: "u1", seq: 3, timestampMs: 300, kind: "delete" },
      { eventId: "e1", workspaceId: "ws_1", entityId: "u1", seq: 1, timestampMs: 100, kind: "upsert", payload: { name: "Old" } },
      { eventId: "e2", workspaceId: "ws_1", entityId: "u1", seq: 2, timestampMs: 200, kind: "patch", payload: { name: "StillOld" } },
    ],
    { includeTombstones: true },
  );
  assert.equal(report.entities.length, 1);
  assert.equal(report.entities[0].deleted, true);
  assert.equal(report.entities[0].data, null);
  assert.equal(report.entities[0].versionSeq, 3);
});
