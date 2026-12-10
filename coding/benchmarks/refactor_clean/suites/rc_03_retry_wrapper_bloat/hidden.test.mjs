import test from "node:test";
import assert from "node:assert/strict";
import { runBilling, runCatalog, runNotifications } from "./src/index.ts";

const reason = new Error("cancelled");
test("cancels a stuck wait without extra attempts or replacing the reason", async () => {
  const controller = new AbortController();
  const attempts = [];
  await assert.rejects(runNotifications(i => {
    attempts.push(i);
    throw new Error("retry");
  }, {
    signal: controller.signal,
    wait: () => { controller.abort(reason); return new Promise(() => {}); },
    random: () => 0,
    shouldRetry: () => true,
  }), e => e === reason);
  assert.deepEqual(attempts, [1]);
});
test("aborted operations neither retry nor call a retry predicate", async () => {
  const controller = new AbortController();
  await assert.rejects(runBilling(() => {
    controller.abort(reason);
    return 4;
  }, {
    signal: controller.signal, wait: assert.fail, random: assert.fail, shouldRetry: assert.fail,
  }), e => e === reason);
  await assert.rejects(runCatalog(assert.fail, {
    signal: controller.signal, wait: assert.fail, random: assert.fail, shouldRetry: assert.fail,
  }), e => e === reason);
});
test("invalid jitter clamps without merging invocations", async () => {
  const changes = [[NaN, Infinity, -1], [1, 0, 0]];
  const waits = await Promise.all(changes.map(async samples => {
    const seen = [];
    await runNotifications(i => { if (i < 4) throw i; }, {
      wait: ms => seen.push(ms), random: () => samples.shift(), shouldRetry: () => true,
    });
    return seen;
  }));
  assert.deepEqual(waits, [[10, 30, 25], [15, 20, 25]]);
});
