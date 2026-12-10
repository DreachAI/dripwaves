import test from "node:test";
import assert from "node:assert/strict";
import { computeBackoffMs, createOutboxEngine } from "./src/index.ts";

test("fencing token prevents slow worker from acking, heartbeating, or nacking after lease reclaim", () => {
  const engine = createOutboxEngine({ baseDelayMs: 100, maxDelayMs: 1000, defaultMaxAttempts: 3 });
  const { message } = engine.enqueue({ workspaceId: "ws_1", topic: "t", idempotencyKey: "k", payload: { x: 1 } }, 0);
  const [l1] = engine.claim({ workerId: "slow_worker", limit: 1, leaseDurationMs: 500 }, 0);
  // At t=500 lease is expired; slow_worker cannot ack or heartbeat
  assert.deepEqual(engine.ack(message.id, l1.fencingToken, 500), { ok: false, reason: "LEASE_EXPIRED" });
  assert.deepEqual(engine.heartbeat(message.id, l1.fencingToken, 500, 500), { ok: false, reason: "LEASE_EXPIRED" });

  // fast_worker reclaims with fencingToken=2
  const [l2] = engine.claim({ workerId: "fast_worker", limit: 1, leaseDurationMs: 500 }, 500);
  assert.equal(l2.fencingToken, 2);
  assert.equal(l2.message.attempts, 2);
  assert.deepEqual(engine.ack(message.id, l1.fencingToken, 510), { ok: false, reason: "STALE_FENCING_TOKEN" });
  assert.deepEqual(engine.nack(message.id, l1.fencingToken, "late", 510), { ok: false, reason: "STALE_FENCING_TOKEN" });

  // fast_worker extends lease and completes delivery
  const hb = engine.heartbeat(message.id, l2.fencingToken, 1000, 900);
  assert.equal(hb.ok, true);
  assert.equal(hb.leaseExpiresAtMs, 1900);
  const done = engine.ack(message.id, l2.fencingToken, 1500);
  assert.equal(done.ok, true);
  assert.equal(done.idempotent, false);
  // Old fencing token must still be rejected even after delivery
  assert.deepEqual(engine.ack(message.id, l1.fencingToken, 1600), { ok: false, reason: "STALE_FENCING_TOKEN" });
});

test("reclaiming an expired lease already at maxAttempts transitions directly to dead_letter", () => {
  const engine = createOutboxEngine({ defaultMaxAttempts: 1 });
  const { message } = engine.enqueue({ workspaceId: "ws_1", topic: "t", idempotencyKey: "k1", payload: {} }, 0);
  const [l1] = engine.claim({ workerId: "w1", limit: 1, leaseDurationMs: 100 }, 0);
  assert.equal(l1.message.attempts, 1);

  const reclaimed = engine.claim({ workerId: "w2", limit: 1, leaseDurationMs: 100 }, 100);
  assert.equal(reclaimed.length, 0);
  const stored = engine.getMessage(message.id, "ws_1");
  assert.equal(stored.status, "dead_letter");
  assert.equal(stored.lastError, "LEASE_EXPIRED_MAX_ATTEMPTS");
});

test("enforces workspace isolation on idempotency, getMessage, redriveDeadLetter, and conflict detection", () => {
  const engine = createOutboxEngine({ defaultMaxAttempts: 2 });
  const mA = engine.enqueue({ workspaceId: "ws_a", topic: "billing", idempotencyKey: "same", payload: { a: 1, b: 2 } }, 0);
  const mB = engine.enqueue({ workspaceId: "ws_b", topic: "billing", idempotencyKey: "same", payload: { a: 999 } }, 0);
  assert.notEqual(mA.message.id, mB.message.id);
  // Key-order invariant duplicate succeeds; differing payload throws conflict
  assert.equal(engine.enqueue({ workspaceId: "ws_a", topic: "billing", idempotencyKey: "same", payload: { b: 2, a: 1 } }, 1).created, false);
  assert.throws(
    () => engine.enqueue({ workspaceId: "ws_a", topic: "billing", idempotencyKey: "same", payload: { a: 2, b: 2 } }, 1),
    /IDEMPOTENCY_CONFLICT/,
  );

  // Move mA to DLQ via permanent nack
  const [lA] = engine.claim({ workerId: "w1", limit: 1, leaseDurationMs: 100, workspaceId: "ws_a" }, 0);
  const nackA = engine.nack(lA.message.id, lA.fencingToken, "bad_payload", 10, { permanent: true });
  assert.equal(nackA.ok, true);
  assert.equal(nackA.status, "dead_letter");

  // Cross-workspace getMessage and redrive return NOT_FOUND / null
  assert.equal(engine.getMessage(mA.message.id, "ws_b"), null);
  assert.deepEqual(engine.redriveDeadLetter(mA.message.id, "ws_b", 20), { ok: false, reason: "NOT_FOUND" });

  // Same-workspace redrive resets attempts and next claim gets a strictly higher fencing token
  const redriven = engine.redriveDeadLetter(mA.message.id, "ws_a", 20);
  assert.equal(redriven.ok, true);
  assert.equal(redriven.message.status, "pending");
  assert.equal(redriven.message.attempts, 0);
  const [lA2] = engine.claim({ workerId: "w2", limit: 1, leaseDurationMs: 100, workspaceId: "ws_a" }, 20);
  assert.ok(lA2.fencingToken > lA.fencingToken);
});

test("computeBackoffMs handles huge attempt counts without overflow and zero baseDelayMs", () => {
  assert.equal(computeBackoffMs(500, { baseDelayMs: 1000, maxDelayMs: 60000 }), 60000);
  assert.equal(computeBackoffMs(10, { baseDelayMs: 0, maxDelayMs: 60000 }), 0);
  assert.throws(() => computeBackoffMs(0), RangeError);
  assert.throws(() => computeBackoffMs(1, { baseDelayMs: 500, maxDelayMs: 100 }), RangeError);
});
