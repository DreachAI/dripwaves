import test from "node:test";
import assert from "node:assert/strict";
import { runBilling, runCatalog } from "./src/index.ts";

test("retries catalog with injected jitter and returns its successful result", async () => {
  const waits = [];
  const out = await runCatalog(i => {
    if (i < 3) throw new Error("busy");
    return "catalog";
  }, {wait: ms => waits.push(ms), random: () => 0.5, shouldRetry: () => true});
  assert.equal(out, "catalog");
  assert.deepEqual(waits, [25, 37]);
});
test("billing exhaustion errors are returned unchanged", async () => {
  const error = new Error("busy");
  const waits = [];
  await assert.rejects(runBilling(() => Promise.reject(error), {
    wait: ms => waits.push(ms), random: () => 0, shouldRetry: () => true,
  }), e => e === error);
  assert.deepEqual(waits, [100]);
});
