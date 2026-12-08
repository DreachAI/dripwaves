import test from "node:test";
import assert from "node:assert/strict";
import { createQuota } from "./src/index.ts";

test("tenant-local watermarks survive empty reads, not other tenant reads", () => {
  const quota = createQuota(3, 5);
  quota.inspect("__proto__", 100);
  assert.equal(quota.take("e\u0301", 1, 1).at, 1);
  assert.equal(quota.take("__proto__", 3, 0).at, 100);
  assert.equal(quota.take("__proto__", 0, 0).used, 3);
  assert.equal(quota.inspect("__proto__", 105).used, 0);
  assert.equal(quota.take("__proto__", 1, 104).at, 105);
});
test("an invalid cost cannot advance time; validation error order remains stable", () => {
  const quota = createQuota(2, 10);
  quota.take("t", 2, 0);
  assert.throws(() => quota.take("t", -1, 100), {message: "BAD_COST"});
  assert.throws(() => quota.take("t", -1, NaN), {message: "BAD_TIME"});
  assert.throws(() => quota.take("", -1, NaN), {message: "BAD_TENANT"});
  assert.equal(quota.take("t", 1, 1).retryAt, 10);
});
