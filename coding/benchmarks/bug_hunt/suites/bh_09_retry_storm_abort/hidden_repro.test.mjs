import assert from "node:assert/strict";
import { JobBatch } from "./src/batch.ts";
import { BatchSender } from "./src/sender.ts";

function fixture(fetch, ids = ["one"]) {
  const queue = new JobBatch();
  const controller = new AbortController();
  const sleeps = [];
  for (const id of ids) queue.enqueue({ id, body: "" });
  const sender = new BatchSender(queue, {
    fetch: (...args) => fetch(controller, ...args),
    sleep: async (ms) => { sleeps.push(ms); },
    now: () => 0,
  });
  return { queue, sender, controller, sleeps };
}

export default [
  ["transport-signal", async () => {
    let observed;
    const { sender, controller } = fixture(async (_, job, signal) => {
      observed = signal;
      return { status: 204 };
    });
    await sender.drain(1, controller.signal);
    assert.equal(observed, controller.signal);
  }],
  ["retry-policy", async () => {
    const replies = [{ status: 429, retryAfter: "2" }, { status: 400 }, { status: 204 }];
    const { sender, controller, sleeps } = fixture(async () => replies.shift() ?? { status: 204 });
    const outcome = await sender.drain(1, controller.signal);
    assert.deepEqual([outcome, sleeps, replies.length], [{ delivered: 0, failed: 1 }, [2000], 1]);
    let attempts = 0;
    const busy = fixture(async () => {
      attempts++;
      return attempts <= 3 ? { status: 429 } : { status: 204 };
    });
    assert.equal((await busy.sender.drain(1, busy.controller.signal)).failed, 1);
    assert.equal(attempts, 3);
  }],
  ["shutdown-release", async () => {
    const { sender, controller, queue } = fixture(async (abort, job) => {
      if (job.id === "two") abort.abort();
      return { status: 204 };
    }, ["one", "two", "three"]);
    await assert.rejects(sender.drain(3, controller.signal), { name: "AbortError" });
    assert.deepEqual(["one", "two", "three"].map((id) => queue.state(id)), ["delivered", "queued", "queued"]);
  }],
];
