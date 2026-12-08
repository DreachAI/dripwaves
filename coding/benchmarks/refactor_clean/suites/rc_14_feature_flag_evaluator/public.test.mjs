import test from "node:test";
import assert from "node:assert/strict";
import { computeBucket, evaluateAllFlags, evaluateFlag } from "./src/index.ts";

const flags = {
  new_checkout: {
    key: "new_checkout",
    enabled: true,
    offVariant: "control",
    workspaceOverrides: { ws_beta: "v2" },
    userOverrides: { ws_beta: { usr_vip: "v3" } },
    rules: [
      {
        id: "enterprise_us",
        conditions: [
          { attribute: "plan", op: "eq", value: "enterprise" },
          { attribute: "country", op: "in", value: ["US", "CA"] },
        ],
        target: { kind: "fixed", variant: "v2" },
      },
    ],
    fallthrough: {
      kind: "rollout",
      weights: [
        { variant: "v2", weight: 5000 },
        { variant: "control", weight: 5000 },
      ],
    },
  },
  disabled_flag: {
    key: "disabled_flag",
    enabled: false,
    offVariant: "off",
    fallthrough: { kind: "fixed", variant: "on" },
  },
};

test("respects precedence: userOverride > workspaceOverride > rule > fallthrough", () => {
  assert.deepEqual(
    evaluateFlag(flags, "new_checkout", { workspaceId: "ws_beta", userId: "usr_vip", plan: "enterprise", country: "US" }),
    { flagKey: "new_checkout", variant: "v3", reason: "USER_OVERRIDE", ruleId: null, bucket: null },
  );
  assert.deepEqual(
    evaluateFlag(flags, "new_checkout", { workspaceId: "ws_beta", userId: "usr_other" }),
    { flagKey: "new_checkout", variant: "v2", reason: "WORKSPACE_OVERRIDE", ruleId: null, bucket: null },
  );
  assert.deepEqual(
    evaluateFlag(flags, "new_checkout", { workspaceId: "ws_1", userId: "usr_1", plan: "enterprise", country: "US" }),
    { flagKey: "new_checkout", variant: "v2", reason: "RULE_MATCH", ruleId: "enterprise_us", bucket: null },
  );
});

test("returns DISABLED and FLAG_NOT_FOUND cleanly", () => {
  assert.equal(evaluateFlag(flags, "disabled_flag", { workspaceId: "ws_1", userId: "u1" }).reason, "DISABLED");
  assert.deepEqual(
    evaluateFlag(flags, "missing", { workspaceId: "ws_1", userId: "u1" }),
    { flagKey: "missing", variant: null, reason: "FLAG_NOT_FOUND", ruleId: null, bucket: null },
  );
});

test("deterministic bucketing is stable and evaluateAllFlags returns sorted keys", () => {
  const b1 = computeBucket("new_checkout", "ws_1", "usr_42");
  const b2 = computeBucket("new_checkout", "ws_1", "usr_42");
  assert.equal(b1, b2);
  assert.ok(b1 >= 0 && b1 < 10000);

  const all = evaluateAllFlags(flags, { workspaceId: "ws_1", userId: "usr_42" });
  assert.deepEqual(Object.keys(all), ["disabled_flag", "new_checkout"]);
});
