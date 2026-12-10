import test from "node:test";
import assert from "node:assert/strict";
import { computeBackoffMs, createOutboxEngine } from "./src/index.ts";

test("enqueues idempotently, claims in FIFO order, and supports idempotent ack", () => {
  const engine = createOutboxEngine({ baseDelayMs: 500, maxDelayMs: 4000, defaultMaxAttempts: 3 });
  const r1 = engine.enqueue({ workspaceId: "ws_1", topic: "email", idempotencyKey: "k1", payload: { to: "a@b.test" } }, 100);
  const r1Dup = engine.enqueue({ workspaceId: "ws_1", topic: "email", idempotencyKey: "k1", payload: { to: "a@b.test" } }, 105);
  assert.equal(r1.created, true);
  assert.equal(r1Dup.created, false);
  assert.equal(r1Dup.message.id, r1.message.id);

  const leases = engine.claim({ workerId: "w1", limit: 5, leaseDurationMs: 1000, workspaceId: "ws_1" }, 100);
  assert.equal(leases.length, 1);
  assert.equal(leases[0].fencingToken, 1);

  const ack1 = engine.ack(leases[0].message.id, 1, 200);
  assert.equal(ack1.ok, true);
  assert.equal(ack1.idempotent, false);

  const ack2 = engine.ack(leases[0].message.id, 1, 250);
  assert.equal(ack2.ok, true);
  assert.equal(ack2.idempotent, true);
  assert.deepEqual(engine.stats("ws_1"), { pending: 0, claimed: 0, delivered: 1, deadLetter: 0 });
});

test("nacks with capped exponential backoff and transitions to dead_letter at maxAttempts", () => {
  assert.equal(computeBackoffMs(1, { baseDelayMs: 500, maxDelayMs: 1500 }), 500);
  assert.equal(computeBackoffMs(2, { baseDelayMs: 500, maxDelayMs: 1500 }), 1000);
  assert.equal(computeBackoffMs(3, { baseDelayMs: 500, maxDelayMs: 1500 }), 1500);

  const engine = createOutboxEngine({ baseDelayMs: 500, maxDelayMs: 2000, defaultMaxAttempts: 2 });
  const { message } = engine.enqueue({ workspaceId: "ws_1", topic: "hook", idempotencyKey: "h1", payload: { id: 1 } }, 0);
  const [l1] = engine.claim({ workerId: "w1", limit: 1, leaseDurationMs: 100 }, 0);
  const n1 = engine.nack(message.id, l1.fencingToken, "timeout", 50);
  assert.equal(n1.ok, true);
  assert.equal(n1.status, "pending");
  assert.equal(n1.nextAttemptAtMs, 550);

  assert.equal(engine.claim({ workerId: "w1", limit: 1, leaseDurationMs: 100 }, 549).length, 0);
  const [l2] = engine.claim({ workerId: "w1", limit: 1, leaseDurationMs: 100 }, 550);
  const n2 = engine.nack(message.id, l2.fencingToken, "still_down", 560);
  assert.equal(n2.ok, true);
  assert.equal(n2.status, "dead_letter");
  assert.equal(n2.nextAttemptAtMs, null);
});
