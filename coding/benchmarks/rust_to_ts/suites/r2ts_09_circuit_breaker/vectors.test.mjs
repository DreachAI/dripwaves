import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { createCircuitBreaker } = await import(target);

function baseConfig(overrides = {}) {
  return {
    windowMs: 10_000n,
    minCalls: 4,
    failureRateBps: 5000, // 50%
    baseOpenMs: 1_000n,
    maxOpenMs: 10_000n,
    halfOpenMaxCalls: 2,
    jitterSeed: 42n,
    startMs: 1_000n,
    ...overrides,
  };
}

function mustCreate(overrides = {}) {
  const res = createCircuitBreaker(baseConfig(overrides));
  assert.equal(res.ok, true, `expected ok breaker, got ${JSON.stringify(res)}`);
  return res.value;
}

// Reference SplitMix64 for exact cross-language determinism assertion
function refSplitmix(seed) {
  const next = BigInt.asUintN(64, seed + 0x9e3779b97f4a7c15n);
  let z = next;
  z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
  z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
  z = BigInt.asUintN(64, z ^ (z >> 31n));
  return [next, z];
}

test("rejects invalid configuration parameters", () => {
  assert.deepEqual(createCircuitBreaker(baseConfig({ windowMs: 0n })), { ok: false, error: "InvalidConfig" });
  assert.deepEqual(createCircuitBreaker(baseConfig({ minCalls: 0 })), { ok: false, error: "InvalidConfig" });
  assert.deepEqual(createCircuitBreaker(baseConfig({ failureRateBps: 0 })), { ok: false, error: "InvalidConfig" });
  assert.deepEqual(createCircuitBreaker(baseConfig({ failureRateBps: 10001 })), { ok: false, error: "InvalidConfig" });
  assert.deepEqual(createCircuitBreaker(baseConfig({ maxOpenMs: 500n })), { ok: false, error: "InvalidConfig" });
  assert.deepEqual(createCircuitBreaker(baseConfig({ halfOpenMaxCalls: 0 })), { ok: false, error: "InvalidConfig" });
  assert.deepEqual(createCircuitBreaker(baseConfig({ jitterSeed: -1n })), { ok: false, error: "OutOfRange" });
});

test("starts Closed and allows requests before minCalls even at 100% failure rate", () => {
  const cb = mustCreate();
  assert.equal(cb.allowRequest(1_000n).value.kind, "Allowed");
  cb.recordFailure(1_000n);
  cb.recordFailure(1_100n);
  const snap = cb.recordFailure(1_200n).value;
  assert.equal(snap.state.kind, "Closed");
  assert.equal(snap.windowTotal, 3);
  assert.equal(snap.windowFailures, 3);
});

test("trips Open at exact basis-point failure threshold once minCalls is reached", () => {
  const cb = mustCreate({ minCalls: 4, failureRateBps: 5000 });
  cb.recordSuccess(1_000n);
  cb.recordSuccess(1_100n);
  cb.recordFailure(1_200n);
  assert.equal(cb.snapshot(1_200n).value.state.kind, "Closed"); // 1/3 < 50%
  const snap = cb.recordFailure(1_300n).value; // 2/4 == 50% -> TRIP!
  assert.equal(snap.state.kind, "Open");
  assert.equal(snap.state.openedAtMs, 1_300n);
  assert.equal(snap.state.consecutiveOpens, 1);
  assert.equal(snap.windowTotal, 0);
  assert.equal(snap.windowFailures, 0);
});

test("computes exact bit-for-bit SplitMix64 jitter backoff delay", () => {
  const seed = 42n;
  const [, rand1] = refSplitmix(seed);
  const expectedDelay1 = 500n + (rand1 % 501n);
  const cb = mustCreate({ minCalls: 1, failureRateBps: 10000, baseOpenMs: 1_000n, jitterSeed: seed });
  const snap = cb.recordFailure(2_000n).value;
  assert.equal(snap.state.kind, "Open");
  assert.equal(snap.state.nextAttemptAtMs, 2_000n + expectedDelay1);
});

test("rejects requests while Open and reports exact retryAfterMs", () => {
  const cb = mustCreate({ minCalls: 1, baseOpenMs: 1_000n });
  const snap = cb.recordFailure(1_000n).value;
  const nextAt = snap.state.nextAttemptAtMs;
  const dec = cb.allowRequest(1_100n).value;
  assert.equal(dec.kind, "Rejected");
  assert.equal(dec.retryAfterMs, nextAt - 1_100n);
});

test("transitions Open -> HalfOpen when nowMs reaches nextAttemptAtMs", () => {
  const cb = mustCreate({ minCalls: 1, halfOpenMaxCalls: 2 });
  const nextAt = cb.recordFailure(1_000n).value.state.nextAttemptAtMs;
  const snap = cb.snapshot(nextAt).value;
  assert.deepEqual(snap.state, { kind: "HalfOpen", inFlight: 0, successes: 0, consecutiveOpens: 1 });
});

test("HalfOpen enforces concurrency limit equal to halfOpenMaxCalls", () => {
  const cb = mustCreate({ minCalls: 1, halfOpenMaxCalls: 2 });
  const nextAt = cb.recordFailure(1_000n).value.state.nextAttemptAtMs;
  assert.equal(cb.allowRequest(nextAt).value.kind, "Allowed");
  assert.equal(cb.allowRequest(nextAt).value.kind, "Allowed");
  const third = cb.allowRequest(nextAt).value;
  assert.equal(third.kind, "Rejected");
  assert.equal(third.retryAfterMs, 0n);
  assert.equal(third.state.inFlight, 2);
});

test("HalfOpen closes after halfOpenMaxCalls successes and resets consecutiveOpens", () => {
  const cb = mustCreate({ minCalls: 1, halfOpenMaxCalls: 2 });
  const nextAt = cb.recordFailure(1_000n).value.state.nextAttemptAtMs;
  cb.allowRequest(nextAt);
  cb.allowRequest(nextAt);
  const mid = cb.recordSuccess(nextAt + 10n).value;
  assert.deepEqual(mid.state, { kind: "HalfOpen", inFlight: 1, successes: 1, consecutiveOpens: 1 });
  // Cannot admit a 3rd probe since inFlight(1) + successes(1) == 2
  assert.equal(cb.allowRequest(nextAt + 10n).value.kind, "Rejected");
  const done = cb.recordSuccess(nextAt + 20n).value;
  assert.deepEqual(done.state, { kind: "Closed" });
  assert.equal(done.windowTotal, 0);
});

test("HalfOpen failure re-opens immediately with exponential backoff and capped maxOpenMs", () => {
  const seed = 99n;
  const cb = mustCreate({
    minCalls: 1,
    baseOpenMs: 1_000n,
    maxOpenMs: 3_000n,
    jitterSeed: seed,
  });
  let [rng, r1] = refSplitmix(seed);
  const d1 = 500n + (r1 % 501n);
  const s1 = cb.recordFailure(1_000n).value.state;
  assert.equal(s1.consecutiveOpens, 1);
  assert.equal(s1.nextAttemptAtMs, 1_000n + d1);

  // Re-open in HalfOpen -> consecutiveOpens=2, raw=2000 -> delay in [1000, 2000]
  let r2;
  [rng, r2] = refSplitmix(rng);
  const d2 = 1_000n + (r2 % 1_001n);
  const t2 = s1.nextAttemptAtMs;
  cb.allowRequest(t2);
  const s2 = cb.recordFailure(t2).value.state;
  assert.equal(s2.kind, "Open");
  assert.equal(s2.consecutiveOpens, 2);
  assert.equal(s2.nextAttemptAtMs, t2 + d2);

  // Re-open again -> consecutiveOpens=3, raw=min(4000, 3000)=3000 -> delay in [1500, 3000]
  let r3;
  [rng, r3] = refSplitmix(rng);
  const d3 = 1_500n + (r3 % 1_501n);
  const t3 = s2.nextAttemptAtMs;
  cb.allowRequest(t3);
  const s3 = cb.recordFailure(t3).value.state;
  assert.equal(s3.consecutiveOpens, 3);
  assert.equal(s3.nextAttemptAtMs, t3 + d3);
});

test("sliding window prunes expired outcomes strictly at ts <= nowMs - windowMs", () => {
  const cb = mustCreate({ windowMs: 1_000n, minCalls: 3, failureRateBps: 5000, startMs: 1_000n });
  cb.recordFailure(1_000n);
  cb.recordFailure(1_100n);
  // At 2_000n, cutoff = 1_000n -> event at 1_000n is pruned! Only event at 1_100n remains.
  const snap = cb.snapshot(2_000n).value;
  assert.equal(snap.windowTotal, 1);
  assert.equal(snap.windowFailures, 1);
  // Adding 2 successes now makes 1/3 = 33.3% < 50%, stays Closed!
  cb.recordSuccess(2_000n);
  const snap2 = cb.recordSuccess(2_050n).value;
  assert.equal(snap2.state.kind, "Closed");
  assert.equal(snap2.windowTotal, 3);
  assert.equal(snap2.windowFailures, 1);
});

test("rejects backwards clock across all methods", () => {
  const cb = mustCreate({ startMs: 5_000n });
  assert.deepEqual(cb.allowRequest(4_999n), { ok: false, error: "ClockWentBackwards" });
  assert.deepEqual(cb.recordSuccess(4_999n), { ok: false, error: "ClockWentBackwards" });
  assert.deepEqual(cb.recordFailure(4_999n), { ok: false, error: "ClockWentBackwards" });
  assert.deepEqual(cb.snapshot(4_999n), { ok: false, error: "ClockWentBackwards" });
});

test("records while Open are ignored without corrupting state", () => {
  const cb = mustCreate({ minCalls: 1, baseOpenMs: 5_000n });
  const openState = cb.recordFailure(1_000n).value.state;
  assert.deepEqual(cb.recordSuccess(1_100n).value.state, openState);
  assert.deepEqual(cb.recordFailure(1_200n).value.state, openState);
});

test("handles baseOpenMs = 1n where half = 0n cleanly", () => {
  const cb = mustCreate({ minCalls: 1, baseOpenMs: 1n, maxOpenMs: 10n });
  const snap = cb.recordFailure(1_000n).value;
  assert.equal(snap.state.kind, "Open");
  // half = 1/2 = 0 -> delay = 0 -> nextAttemptAtMs = 1_000n
  assert.equal(snap.state.nextAttemptAtMs, 1_000n);
});

test("identical jitterSeed produces identical backoff sequences", () => {
  const a = mustCreate({ minCalls: 1, jitterSeed: 123456789n });
  const b = mustCreate({ minCalls: 1, jitterSeed: 123456789n });
  let ta = 1_000n;
  let tb = 1_000n;
  for (let i = 0; i < 5; i += 1) {
    const sa = a.recordFailure(ta).value.state;
    const sb = b.recordFailure(tb).value.state;
    assert.deepEqual(sa, sb);
    ta = sa.nextAttemptAtMs;
    tb = sb.nextAttemptAtMs;
    a.allowRequest(ta);
    b.allowRequest(tb);
  }
});

test("precision basis points check: 1 failure in 3 calls is 3333 bps, trips at 3333 but not 3334", () => {
  const cb1 = mustCreate({ minCalls: 3, failureRateBps: 3333 });
  cb1.recordSuccess(1_000n);
  cb1.recordSuccess(1_001n);
  assert.equal(cb1.recordFailure(1_002n).value.state.kind, "Open"); // 10000 >= 9999

  const cb2 = mustCreate({ minCalls: 3, failureRateBps: 3334 });
  cb2.recordSuccess(1_000n);
  cb2.recordSuccess(1_001n);
  assert.equal(cb2.recordFailure(1_002n).value.state.kind, "Closed"); // 10000 < 10002
});
