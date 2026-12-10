import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { createTokenBucket } = await import(target);

function mustCreate(cfg) {
  const res = createTokenBucket(cfg);
  assert.equal(res.ok, true, `expected ok bucket, got ${JSON.stringify(res)}`);
  return res.value;
}

test("rejects zero capacity, zero refill rate, initial > capacity, and negative u64", () => {
  assert.deepEqual(
    createTokenBucket({ capacity: 0n, refillPerSec: 10n, startMs: 0n }),
    { ok: false, error: "InvalidCapacity" },
  );
  assert.deepEqual(
    createTokenBucket({ capacity: 10n, refillPerSec: 0n, startMs: 0n }),
    { ok: false, error: "InvalidRefillRate" },
  );
  assert.deepEqual(
    createTokenBucket({ capacity: 5n, refillPerSec: 1n, initialTokens: 6n, startMs: 0n }),
    { ok: false, error: "InitialExceedsCapacity" },
  );
  assert.deepEqual(
    createTokenBucket({ capacity: -1n, refillPerSec: 1n, startMs: 0n }),
    { ok: false, error: "OutOfRange" },
  );
});

test("defaults initialTokens to full capacity and allows burst", () => {
  const b = mustCreate({ capacity: 5n, refillPerSec: 2n, startMs: 1000n });
  assert.deepEqual(b.available(1000n), { ok: true, value: 5n });
  assert.deepEqual(b.tryAcquire(5n, 1000n), {
    ok: true,
    value: { kind: "Allowed", remainingTokens: 0n },
  });
  assert.deepEqual(b.tryAcquire(1n, 1000n), {
    ok: true,
    value: { kind: "Limited", retryAfterMs: 500n, availableTokens: 0n },
  });
});

test("supports starting empty via initialTokens: 0n", () => {
  const b = mustCreate({ capacity: 10n, refillPerSec: 4n, initialTokens: 0n, startMs: 0n });
  assert.deepEqual(b.available(0n), { ok: true, value: 0n });
  assert.deepEqual(b.tryAcquire(1n, 0n), {
    ok: true,
    value: { kind: "Limited", retryAfterMs: 250n, availableTokens: 0n },
  });
  assert.deepEqual(b.tryAcquire(1n, 250n), {
    ok: true,
    value: { kind: "Allowed", remainingTokens: 0n },
  });
});

test("preserves sub-token milli-token accumulation across repeated polls", () => {
  const b = mustCreate({ capacity: 10n, refillPerSec: 1n, initialTokens: 0n, startMs: 0n });
  assert.deepEqual(b.available(400n), { ok: true, value: 0n });
  assert.deepEqual(b.available(800n), { ok: true, value: 0n });
  assert.deepEqual(b.tryAcquire(1n, 999n), {
    ok: true,
    value: { kind: "Limited", retryAfterMs: 1n, availableTokens: 0n },
  });
  assert.deepEqual(b.tryAcquire(1n, 1000n), {
    ok: true,
    value: { kind: "Allowed", remainingTokens: 0n },
  });
});

test("computes exact ceiling retryAfterMs for non-divisible rates (e.g. 3 tokens/sec)", () => {
  const b = mustCreate({ capacity: 3n, refillPerSec: 3n, initialTokens: 0n, startMs: 0n });
  // 1000 / 3 = 333.333... -> ceil is 334ms
  assert.deepEqual(b.tryAcquire(1n, 0n), {
    ok: true,
    value: { kind: "Limited", retryAfterMs: 334n, availableTokens: 0n },
  });
  // At 333ms: 333 * 3 = 999 milli-tokens -> deficit 1 -> ceil(1/3) = 1ms
  assert.deepEqual(b.tryAcquire(1n, 333n), {
    ok: true,
    value: { kind: "Limited", retryAfterMs: 1n, availableTokens: 0n },
  });
  // At 334ms: 334 * 3 = 1002 milli-tokens -> allowed, 2 milli-tokens left!
  assert.deepEqual(b.tryAcquire(1n, 334n), {
    ok: true,
    value: { kind: "Allowed", remainingTokens: 0n },
  });
  // Next token needs 998 milli-tokens -> ceil(998/3) = 333ms!
  assert.deepEqual(b.tryAcquire(1n, 334n), {
    ok: true,
    value: { kind: "Limited", retryAfterMs: 333n, availableTokens: 0n },
  });
});

test("refill saturates at capacity and does not overflow on huge elapsed time", () => {
  const b = mustCreate({ capacity: 100n, refillPerSec: 1_000_000n, initialTokens: 0n, startMs: 0n });
  assert.deepEqual(b.available(18446744073709551615n), { ok: true, value: 100n });
  assert.deepEqual(b.timeUntilFullMs(18446744073709551615n), { ok: true, value: 0n });
});

test("rejects backwards clock without mutating state", () => {
  const b = mustCreate({ capacity: 5n, refillPerSec: 1n, startMs: 500n });
  assert.deepEqual(b.available(1000n), { ok: true, value: 5n });
  assert.deepEqual(b.available(999n), { ok: false, error: "ClockWentBackwards" });
  assert.deepEqual(b.tryAcquire(1n, 999n), { ok: false, error: "ClockWentBackwards" });
  assert.deepEqual(b.timeUntilFullMs(999n), { ok: false, error: "ClockWentBackwards" });
  assert.deepEqual(b.available(1000n), { ok: true, value: 5n });
});

test("rejects zero cost and cost exceeding capacity before checking clock or mutating", () => {
  const b = mustCreate({ capacity: 3n, refillPerSec: 1n, startMs: 100n });
  assert.deepEqual(b.tryAcquire(0n, 100n), { ok: false, error: "ZeroCost" });
  assert.deepEqual(b.tryAcquire(4n, 100n), { ok: false, error: "ExceedsCapacity" });
  assert.deepEqual(b.available(100n), { ok: true, value: 3n });
});

test("limited acquire does not consume available tokens", () => {
  const b = mustCreate({ capacity: 5n, refillPerSec: 1n, initialTokens: 2n, startMs: 0n });
  assert.deepEqual(b.tryAcquire(4n, 0n), {
    ok: true,
    value: { kind: "Limited", retryAfterMs: 2000n, availableTokens: 2n },
  });
  assert.deepEqual(b.tryAcquire(2n, 0n), {
    ok: true,
    value: { kind: "Allowed", remainingTokens: 0n },
  });
});

test("timeUntilFullMs accurately tracks partial refills", () => {
  const b = mustCreate({ capacity: 10n, refillPerSec: 4n, initialTokens: 2n, startMs: 0n });
  // deficit = 8 tokens = 8000 milli-tokens -> 8000 / 4 = 2000ms
  assert.deepEqual(b.timeUntilFullMs(0n), { ok: true, value: 2000n });
  assert.deepEqual(b.timeUntilFullMs(500n), { ok: true, value: 1500n });
  assert.deepEqual(b.timeUntilFullMs(2000n), { ok: true, value: 0n });
});

test("high refill rate (> 1000 tokens/sec) works at 1ms granularity", () => {
  const b = mustCreate({ capacity: 10_000n, refillPerSec: 5_000n, initialTokens: 0n, startMs: 0n });
  assert.deepEqual(b.available(1n), { ok: true, value: 5n });
  assert.deepEqual(b.tryAcquire(6n, 1n), {
    ok: true,
    value: { kind: "Limited", retryAfterMs: 1n, availableTokens: 5n },
  });
  assert.deepEqual(b.tryAcquire(6n, 2n), {
    ok: true,
    value: { kind: "Allowed", remainingTokens: 4n },
  });
});

test("multi-step burst, drain, wait, and recover sequence", () => {
  const b = mustCreate({ capacity: 4n, refillPerSec: 2n, startMs: 10_000n });
  assert.deepEqual(b.tryAcquire(3n, 10_000n), { ok: true, value: { kind: "Allowed", remainingTokens: 1n } });
  assert.deepEqual(b.tryAcquire(2n, 10_250n), {
    ok: true,
    value: { kind: "Limited", retryAfterMs: 250n, availableTokens: 1n },
  });
  assert.deepEqual(b.tryAcquire(2n, 10_500n), { ok: true, value: { kind: "Allowed", remainingTokens: 0n } });
  assert.deepEqual(b.timeUntilFullMs(10_500n), { ok: true, value: 2000n });
});

test("handles u64 boundary startMs and cost", () => {
  const max = 18446744073709551615n;
  const b = mustCreate({ capacity: max, refillPerSec: 1n, initialTokens: 0n, startMs: max - 10n });
  assert.deepEqual(b.available(max), { ok: true, value: 0n });
  const res = b.tryAcquire(max, max);
  assert.equal(res.ok, true);
  assert.equal(res.value.kind, "Limited");
  assert.equal(res.value.retryAfterMs, max);
});

test("rejects negative or >u64 nowMs and cost", () => {
  const b = mustCreate({ capacity: 5n, refillPerSec: 1n, startMs: 0n });
  assert.deepEqual(b.available(-1n), { ok: false, error: "OutOfRange" });
  assert.deepEqual(b.tryAcquire(-5n, 0n), { ok: false, error: "OutOfRange" });
  assert.deepEqual(b.tryAcquire(18446744073709551616n, 0n), { ok: false, error: "OutOfRange" });
});

test("exact retryAfterMs always succeeds on next call at nowMs + retryAfterMs", () => {
  const b = mustCreate({ capacity: 7n, refillPerSec: 7n, initialTokens: 0n, startMs: 100n });
  let now = 100n;
  for (const cost of [1n, 2n, 3n, 5n, 7n]) {
    const r1 = b.tryAcquire(cost, now);
    assert.equal(r1.ok, true);
    if (r1.value.kind === "Limited") {
      now += r1.value.retryAfterMs;
      const r2 = b.tryAcquire(cost, now);
      assert.equal(r2.ok, true);
      assert.equal(r2.value.kind, "Allowed");
    }
  }
});
