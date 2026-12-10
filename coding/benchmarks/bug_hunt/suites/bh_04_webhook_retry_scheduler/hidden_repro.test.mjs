import assert from "node:assert/strict";
import { Schedule } from "./src/schedule.ts";
import { WebhookWorker } from "./src/worker.ts";

function setup(handler) {
  const queue = new Schedule();
  queue.enqueue("a", "cycle.closed", 3_000);
  queue.enqueue("b", "cycle.closed", 3_100);
  const controller = new AbortController();
  const worker = new WebhookWorker(queue, handler, () => 4_000);
  return { queue, controller, tick: () => worker.tick(2, controller.signal) };
}

export default [
  ["forward-signal", async () => {
    const seen = [];
    const { tick, controller } = setup(async (_, signal) => { seen.push(signal); return { status: 204 }; });
    await tick();
    assert.deepEqual(seen, [controller.signal, controller.signal]);
  }],
  ["status-policy", async () => {
    const { tick, queue } = setup(async ({ id }) => id === "a" ? { status: 429, retryAfter: "2" } : { status: 400 });
    assert.deepEqual(await tick(), { delivered: 0, deferred: 1, failed: 1 });
    assert.deepEqual([queue.read("a").dueAt, queue.read("b").state], [6_000, "failed"]);
  }],
  ["release-claims", async () => {
    const { tick, queue, controller } = setup(async () => { controller.abort(); return { status: 204 }; });
    await assert.rejects(tick(), { name: "AbortError" });
    assert.deepEqual(["a", "b"].map((id) => [queue.read(id).state, queue.read(id).dueAt]),
      [["scheduled", 4_000], ["scheduled", 4_000]]);
  }],
];
