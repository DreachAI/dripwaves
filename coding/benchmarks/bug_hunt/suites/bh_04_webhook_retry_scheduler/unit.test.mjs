import assert from "node:assert/strict";
import { Schedule } from "./src/schedule.ts";
import { WebhookWorker } from "./src/worker.ts";

function fixture(handler = async () => ({ status: 204 }), maxAttempts = 4) {
  const schedule = new Schedule();
  schedule.enqueue("a", "invoice.created", 1_000);
  const controller = new AbortController();
  let now = 1_500;
  const worker = new WebhookWorker(schedule, handler, () => now, maxAttempts);
  return { schedule, controller, tick: (limit = 10) => worker.tick(limit, controller.signal),
    advance: (ms) => { now += ms; } };
}

export default [
  ["due delivery settles once", async () => {
    const { schedule, tick } = fixture();
    assert.equal((await tick()).delivered, 1);
    assert.equal((await tick()).delivered, 0);
    assert.equal(schedule.read("a").attempts, 1);
  }],
  ["future events remain scheduled", async () => {
    const { schedule, tick } = fixture();
    schedule.enqueue("b", "invoice.paid", 2_000);
    await tick();
    assert.equal(schedule.read("b").state, "scheduled");
  }],
  ["temporary response defers until the default delay", async () => {
    const { schedule, tick } = fixture(async () => ({ status: 503 }));
    assert.equal((await tick()).deferred, 1);
    assert.equal(schedule.read("a").dueAt, 6_500);
  }],
  ["the next tick retries only when due", async () => {
    let calls = 0;
    const { tick, advance } = fixture(async () => ({ status: ++calls === 1 ? 503 : 200 }));
    await tick();
    await tick();
    advance(5_000);
    assert.equal((await tick()).delivered, 1);
    assert.equal(calls, 2);
  }],
  ["exhausted retries settle failed", async () => {
    const { schedule, tick } = fixture(async () => ({ status: 503 }), 1);
    assert.equal((await tick()).failed, 1);
    assert.equal(schedule.read("a").state, "failed");
  }],
  ["claim orders oldest work before newer work", async () => {
    const seen = [];
    const { schedule, tick } = fixture(async (row) => { seen.push(row.id); return { status: 202 }; });
    schedule.enqueue("b", "invoice.paid", 500);
    await tick(1);
    assert.deepEqual(seen, ["b"]);
  }],
  ["duplicate scheduled ids are rejected", () => {
    const { schedule } = fixture();
    assert.throws(() => schedule.enqueue("a", "invoice.paid", 1_100));
  }],
  ["pre-aborted tick leaves rows scheduled", async () => {
    const { schedule, controller, tick } = fixture();
    controller.abort();
    await assert.rejects(tick(), { name: "AbortError" });
    assert.equal(schedule.read("a").state, "scheduled");
  }],
];
