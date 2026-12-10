import test from "node:test";
import assert from "node:assert/strict";
import { computeBucket, evaluateFlag } from "./src/index.ts";

test("isolates user overrides and bucket hashing strictly by workspaceId", () => {
  const flags = {
    f1: {
      key: "f1",
      enabled: true,
      offVariant: "off",
      userOverrides: { ws_a: { usr_1: "on" } },
      fallthrough: { kind: "fixed", variant: "off" },
    },
  };
  assert.equal(evaluateFlag(flags, "f1", { workspaceId: "ws_a", userId: "usr_1" }).variant, "on");
  assert.equal(evaluateFlag(flags, "f1", { workspaceId: "ws_b", userId: "usr_1" }).variant, "off");
  assert.notEqual(computeBucket("salt", "ws_a", "usr_1"), computeBucket("salt", "ws_b", "usr_1"));
});

test("handles prerequisite chains, failures, and direct or indirect cycles", () => {
  const flags = {
    base: { key: "base", enabled: true, offVariant: "off", fallthrough: { kind: "fixed", variant: "ready" } },
    child: {
      key: "child",
      enabled: true,
      offVariant: "off",
      prerequisites: [{ flagKey: "base", requiredVariant: "ready" }],
      fallthrough: { kind: "fixed", variant: "child_on" },
    },
    blocked: {
      key: "blocked",
      enabled: true,
      offVariant: "fallback",
      prerequisites: [{ flagKey: "base", requiredVariant: "other" }],
      fallthrough: { kind: "fixed", variant: "on" },
    },
    cyc_a: {
      key: "cyc_a",
      enabled: true,
      offVariant: "safe_a",
      prerequisites: [{ flagKey: "cyc_b", requiredVariant: "on" }],
      fallthrough: { kind: "fixed", variant: "on" },
    },
    cyc_b: {
      key: "cyc_b",
      enabled: true,
      offVariant: "safe_b",
      prerequisites: [{ flagKey: "cyc_a", requiredVariant: "on" }],
      fallthrough: { kind: "fixed", variant: "on" },
    },
  };
  const ctx = { workspaceId: "ws_1", userId: "u1" };
  assert.equal(evaluateFlag(flags, "child", ctx).variant, "child_on");
  assert.deepEqual(evaluateFlag(flags, "blocked", ctx), {
    flagKey: "blocked",
    variant: "fallback",
    reason: "PREREQUISITE_FAILED",
    ruleId: null,
    bucket: null,
  });
  assert.deepEqual(evaluateFlag(flags, "cyc_a", ctx), {
    flagKey: "cyc_a",
    variant: "safe_a",
    reason: "PREREQUISITE_CYCLE",
    ruleId: null,
    bucket: null,
  });
});

test("evaluates numeric comparisons safely without string coercion and handles negate + missing attributes", () => {
  const flags = {
    f: {
      key: "f",
      enabled: true,
      offVariant: "off",
      rules: [
        {
          id: "num_rule",
          conditions: [{ attribute: "seats", op: "gte", value: 10 }],
          target: { kind: "fixed", variant: "big" },
        },
        {
          id: "neg_prefix",
          conditions: [{ attribute: "email", op: "ends_with", value: "@internal.test", negate: true }],
          target: { kind: "fixed", variant: "external" },
        },
      ],
      fallthrough: { kind: "fixed", variant: "default" },
    },
  };
  // String "100" must NOT satisfy numeric gte 10
  assert.equal(
    evaluateFlag(flags, "f", { workspaceId: "ws", userId: "u", attributes: { seats: "100", email: "a@internal.test" } }).variant,
    "default",
  );
  // NaN must NOT satisfy numeric gte even with negate
  assert.equal(
    evaluateFlag(flags, "f", { workspaceId: "ws", userId: "u", attributes: { seats: Number.NaN, email: "a@internal.test" } }).variant,
    "default",
  );
  // Missing email matches negated ends_with
  assert.equal(
    evaluateFlag(flags, "f", { workspaceId: "ws", userId: "u", attributes: { seats: 5 } }).variant,
    "external",
  );
  // Real numeric seats >= 10 matches num_rule first
  assert.equal(
    evaluateFlag(flags, "f", { workspaceId: "ws", userId: "u", attributes: { seats: 10 } }).variant,
    "big",
  );
});

test("handles partial rollout miss, UTF-8 bucketing, and invalid weights or blank context", () => {
  const bucket = computeBucket("s", "ws_🚀", "usr_é");
  const flags = {
    partial: {
      key: "partial",
      enabled: true,
      offVariant: "off",
      salt: "s",
      fallthrough: { kind: "rollout", weights: [{ variant: "on", weight: bucket }] },
    },
    exactHit: {
      key: "exactHit",
      enabled: true,
      offVariant: "off",
      salt: "s",
      fallthrough: { kind: "rollout", weights: [{ variant: "on", weight: bucket + 1 }] },
    },
    overWeight: {
      key: "overWeight",
      enabled: true,
      offVariant: "off",
      fallthrough: { kind: "rollout", weights: [{ variant: "a", weight: 6000 }, { variant: "b", weight: 5000 }] },
    },
  };
  const ctx = { workspaceId: "ws_🚀", userId: "usr_é" };
  const miss = evaluateFlag(flags, "partial", ctx);
  assert.equal(miss.reason, "ROLLOUT_MISS");
  assert.equal(miss.variant, "off");
  assert.equal(miss.bucket, bucket);

  const hit = evaluateFlag(flags, "exactHit", ctx);
  assert.equal(hit.reason, "FALLTHROUGH");
  assert.equal(hit.variant, "on");

  assert.throws(() => evaluateFlag(flags, "overWeight", ctx), RangeError);
  assert.throws(() => evaluateFlag(flags, "partial", { workspaceId: " ", userId: "u" }), RangeError);
});
