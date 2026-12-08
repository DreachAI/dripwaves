import assert from "node:assert/strict";
import { JobBatch } from "./src/batch.ts";
import { BatchSender } from "./src/sender.ts";

function fixture(replies = [204], ids = ["one"], maxAttempts) {
  const queue = new JobBatch();
  for (const id of ids) queue.enqueue({ id, body: `job:${id}` });
  const calls = [];
  const sleeps = [];
  const signal = new AbortController().signal;
  const sender = new BatchSender(queue, {
    fetch: async (job) => {
      calls.push(job.id);
      return { status: replies.shift() ?? 204 };
    },
    sleep: async (ms) => { sleeps.push(ms); },
    now: () => 0,
  }, maxAttempts);
  return { queue, sender, calls, sleeps, signal };
}

export default [
  ["settles a successful job", async () => {
    const { queue, sender, signal } = fixture();
    assert.deepEqual(await sender.drain(1, signal), { delivered: 1, failed: 0 });
    assert.equal(queue.state("one"), "delivered");
  }],
  ["recovers from one transient response", async () => {
    const { sender, calls, sleeps, signal } = fixture([503, 204]);
    assert.equal((await sender.drain(1, signal)).delivered, 1);
    assert.deepEqual([calls, sleeps], [["one", "one"], [100]]);
  }],
  ["exhausted server failures settle failed", async () => {
    const { queue, sender, calls, signal } = fixture([503, 503, 503], ["one"], 2);
    assert.equal((await sender.drain(1, signal)).failed, 1);
    assert.deepEqual([queue.state("one"), calls.length], ["failed", 2]);
  }],
  ["a drain respects the claim limit", async () => {
    const { queue, sender, calls, signal } = fixture([204, 204], ["one", "two"]);
    await sender.drain(1, signal);
    assert.deepEqual([calls, queue.state("two")], [["one"], "queued"]);
  }],
  ["empty queue returns empty summary", async () => {
    const { sender, signal } = fixture([], []);
    assert.deepEqual(await sender.drain(3, signal), { delivered: 0, failed: 0 });
  }],
  ["queued job ids are unique", () => {
    const { queue } = fixture();
    assert.throws(() => queue.enqueue({ id: "one", body: "duplicate" }), RangeError);
  }],
  ["invalid limits do not claim anything", async () => {
    const { sender, queue, signal } = fixture();
    await assert.rejects(sender.drain(0, signal), RangeError);
    assert.equal(queue.state("one"), "queued");
  }],
  ["a pre-aborted drain leaves jobs queued", async () => {
    const { queue, sender, calls } = fixture();
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(sender.drain(1, controller.signal), { name: "AbortError" });
    assert.deepEqual([calls, queue.state("one")], [[], "queued"]);
  }],
];
