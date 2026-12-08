import assert from "node:assert/strict";
import { Outbox } from "./src/store.ts";
import { DeliveryTimeout, OutboxWorker } from "./src/worker.ts";

const msg = (id) => ({ id, dueAt: 0, payload: { headline: "export ready", tags: ["reporting"] } });
const timing = { leaseMs: 10, retryMs: 5 };

export default [
  ["stale-claim-fence", () => {
    const store = new Outbox(3);
    store.enqueue(msg("a"));
    const old = store.claim(0, 1, 5)[0];
    const fresh = store.claim(5, 1, 5)[0];
    assert.equal(store.settle(old, "retry", 50), false);
    assert.equal(store.read("a").stamp, fresh.stamp);
    assert.equal(store.settle(fresh, "delivered", 5), true);
  }],
  ["dead-letter-threshold", () => {
    const store = new Outbox(2);
    store.enqueue(msg("a"));
    for (const now of [0, 5]) store.settle(store.claim(now, 1, 5)[0], "retry", now + 5);
    assert.deepEqual([store.read("a").attempts, store.read("a").state, store.claim(20, 1, 5)],
      [2, "dead_letter", []]);
  }],
  ["shutdown-release", async () => {
    const store = new Outbox(3);
    for (const id of ["a", "b", "c"]) store.enqueue(msg(id));
    const controller = new AbortController();
    const worker = new OutboxWorker(store, async () => { controller.abort(); return "delivered"; }, () => 10, timing);
    assert.equal(await worker.drain(3, controller.signal), 1);
    assert.deepEqual(store.claim(10, 3, 5).map((row) => row.id), ["b", "c"]);
  }],
  ["stable-delivery-key", async () => {
    const store = new Outbox(3);
    store.enqueue(msg("a"));
    const committed = new Set();
    let now = 0;
    const worker = new OutboxWorker(store, async (delivery) => {
      committed.add(delivery.idempotencyKey);
      if (now === 0) throw new DeliveryTimeout("response lost after commit");
      return "delivered";
    }, () => now, timing);
    const { signal } = new AbortController();
    await worker.drain(1, signal);
    now = 5;
    await worker.drain(1, signal);
    assert.equal(committed.size, 1);
    assert.equal(store.read("a").state, "delivered");
  }],
  ["retry-payload-alias", async () => {
    const store = new Outbox(3);
    store.enqueue(msg("a"));
    let now = 0;
    let secondTags;
    const worker = new OutboxWorker(store, async ({ payload }) => {
      if (now === 0) {
        payload.tags.push("attempt-local");
        return "retry";
      }
      secondTags = [...payload.tags];
      return "delivered";
    }, () => now, timing);
    const { signal } = new AbortController();
    await worker.drain(1, signal);
    now = 5;
    await worker.drain(1, signal);
    assert.deepEqual(secondTags, ["reporting"]);
  }],
];
