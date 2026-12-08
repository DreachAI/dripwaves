import test from "node:test";
import assert from "node:assert/strict";
import { compactEvents, createEventCompactor } from "./src/index.ts";

test("isolates eventIds, entityIds, and retention watermarks strictly by workspaceId", () => {
  const c = createEventCompactor({ retentionMs: 100 });
  assert.equal(c.ingest({ eventId: "shared_id", workspaceId: "ws_a", entityId: "item_1", seq: 1, timestampMs: 1000, kind: "upsert", payload: { ws: "A" } }), "accepted");
  // Same eventId & entityId in ws_b with much smaller timestamp must NOT collide or expire
  assert.equal(c.ingest({ eventId: "shared_id", workspaceId: "ws_b", entityId: "item_1", seq: 1, timestampMs: 50, kind: "upsert", payload: { ws: "B" } }), "accepted");
  // Late event in ws_a outside ws_a watermark retention window expires
  assert.equal(c.ingest({ eventId: "late_a", workspaceId: "ws_a", entityId: "item_1", seq: 2, timestampMs: 899, kind: "patch", payload: { x: 1 } }), "expired");

  const snapAll = c.snapshot();
  assert.equal(snapAll.entities.length, 2);
  assert.deepEqual(snapAll.entities.map((e) => [e.workspaceId, e.data.ws]), [["ws_a", "A"], ["ws_b", "B"]]);
  assert.equal(snapAll.stats.expiredDropped, 1);

  const snapB = c.snapshot("ws_b");
  assert.equal(snapB.entities.length, 1);
  assert.equal(snapB.entities[0].workspaceId, "ws_b");
});

test("supports permanent tombstones when allowResurrection is false vs resurrection when true", () => {
  const events = [
    { eventId: "e1", workspaceId: "ws_1", entityId: "u1", seq: 1, timestampMs: 10, kind: "upsert", payload: { v: 1 } },
    { eventId: "e2", workspaceId: "ws_1", entityId: "u1", seq: 2, timestampMs: 20, kind: "delete" },
    { eventId: "e3", workspaceId: "ws_1", entityId: "u1", seq: 3, timestampMs: 30, kind: "upsert", payload: { v: 2 } },
  ];
  const resurrected = compactEvents(events, { allowResurrection: true });
  assert.equal(resurrected.entities.length, 1);
  assert.deepEqual(resurrected.entities[0].data, { v: 2 });

  const permanent = compactEvents(events, { allowResurrection: false, includeTombstones: true });
  assert.equal(permanent.entities[0].deleted, true);
  assert.equal(permanent.entities[0].versionSeq, 2);
  assert.equal(permanent.stats.staleDropped, 1);
});

test("tracks orphan patches, handles same-seq tie-breaking, and isolates snapshots from caller mutation", () => {
  const c = createEventCompactor();
  const payload = { nested: { count: 0 }, flag: false, text: "" };
  c.ingest({ eventId: "p_orphan", workspaceId: "ws_1", entityId: "ghost", seq: 1, timestampMs: 10, kind: "patch", payload: { a: 1 } });
  c.ingest({ eventId: "b_ev", workspaceId: "ws_1", entityId: "e1", seq: 1, timestampMs: 10, kind: "upsert", payload });
  c.ingest({ eventId: "a_ev", workspaceId: "ws_1", entityId: "e1", seq: 1, timestampMs: 10, kind: "upsert", payload: { nested: { count: 99 } } });
  // Mutate caller input after ingest
  payload.nested.count = 777;

  const snap1 = c.snapshot();
  assert.equal(snap1.stats.orphanPatchesDropped, 1);
  // a_ev runs before b_ev on identical (seq, timestampMs), so b_ev wins with preserved falsy values
  assert.deepEqual(snap1.entities[0].data, { nested: { count: 0 }, flag: false, text: "" });
  // Mutate snapshot output and confirm internal state is untouched
  snap1.entities[0].data.nested.count = 888;
  const snap2 = c.snapshot();
  assert.equal(snap2.entities[0].data.nested.count, 0);
});

test("rejects malformed events and invalid retentionMs", () => {
  assert.throws(() => createEventCompactor({ retentionMs: -1 }), RangeError);
  assert.throws(() => compactEvents([{ eventId: "", workspaceId: "w", entityId: "e", seq: 1, timestampMs: 0, kind: "delete" }]), RangeError);
  assert.throws(() => compactEvents([{ eventId: "1", workspaceId: "w", entityId: "e", seq: 0, timestampMs: 0, kind: "delete" }]), RangeError);
  assert.throws(() => compactEvents([{ eventId: "1", workspaceId: "w", entityId: "e", seq: 1, timestampMs: -5, kind: "delete" }]), RangeError);
});
