import test from "node:test";
import assert from "node:assert/strict";
import { createQuota } from "./src/index.ts";

test("reports the earliest expiry that frees enough weighted quota", () => {
  const quota = createQuota(7, 10);
  assert.deepEqual(quota.take("org", 2, 5), {allowed: true, at: 5, used: 2, remaining: 5});
  quota.take("org", 5, 8);
  assert.deepEqual(quota.take("org", 4, 9), {allowed: false, at: 9, used: 7, remaining: 0, retryAt: 18});
  assert.deepEqual(quota.inspect("org", 15), {at: 15, used: 5, remaining: 2});
});
test("rejects invalid configuration and reports impossible requests", () => {
  assert.throws(() => createQuota(0), {message: "BAD_SETTINGS"});
  assert.equal(createQuota(3).take("org", 4, 0).retryAt, null);
});
