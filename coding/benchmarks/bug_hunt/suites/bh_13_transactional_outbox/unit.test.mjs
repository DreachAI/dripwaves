import assert from "node:assert/strict";
import { Outbox } from "./src/store.ts";
import { OutboxWorker } from "./src/worker.ts";

const message = (id, dueAt = 0) => ({ id, dueAt, payload: { headline: "invoice ready", tags: ["billing"] } });
const signal = () => new AbortController().signal;
function fixture(handler = async () => "delivered") {
  const store = new Outbox(3);
  const worker = new OutboxWorker(store, handler, () => 10, { leaseMs: 100, retryMs: 20 });
  return { store, worker };
}

export default [
  ["enqueue is eventually delivered", async () => {
    const { store, worker } = fixture();
    store.enqueue(message("a"));
    assert.equal(await worker.drain(2, signal()), 1);
    assert.equal(store.read("a").state, "delivered");
  }],
  ["delivered jobs are not reclaimed", async () => {
    const { store, worker } = fixture();
    store.enqueue(message("a"));
    await worker.drain(1, signal());
    assert.deepEqual(store.claim(5_000, 1, 10), []);
  }],
  ["future due rows are not claimed", async () => {
    const { store, worker } = fixture();
    store.enqueue(message("a", 11));
    assert.equal(await worker.drain(1, signal()), 0);
  }],
  ["claim respects a batch limit", async () => {
    const { store, worker } = fixture();
    store.enqueue(message("b", 2));
    store.enqueue(message("a", 1));
    await worker.drain(1, signal());
    assert.deepEqual(["a", "b"].map((id) => store.read(id).state), ["delivered", "queued"]);
  }],
  ["retry is deferred and counted", async () => {
    const { store, worker } = fixture(async () => "retry");
    store.enqueue(message("a"));
    await worker.drain(1, signal());
    assert.deepEqual([store.read("a").dueAt, store.read("a").attempts], [30, 1]);
  }],
  ["a live claim excludes a second worker", () => {
    const { store } = fixture();
    store.enqueue(message("a"));
    assert.equal(store.claim(10, 1, 100).length, 1);
    assert.equal(store.claim(11, 1, 100).length, 0);
  }],
  ["expired lease can be reclaimed", () => {
    const { store } = fixture();
    store.enqueue(message("a"));
    const first = store.claim(10, 1, 10)[0];
    const second = store.claim(20, 1, 10)[0];
    assert.notEqual(first.stamp, second.stamp);
  }],
  ["unclaimed row cannot settle", () => {
    const { store } = fixture();
    store.enqueue(message("a"));
    assert.equal(store.settle(store.read("a"), "delivered", 0), false);
  }],
  ["releasing claims returns rows to the queue", () => {
    const { store } = fixture();
    store.enqueue(message("a"));
    store.release(store.claim(10, 1, 100), 11);
    assert.deepEqual([store.read("a").state, store.read("a").dueAt], ["queued", 11]);
  }],
  ["incoming payload can be reused without changing stored rows", () => {
    const { store } = fixture();
    const source = message("a");
    store.enqueue(source);
    source.payload.tags.push("external");
    assert.deepEqual(store.read("a").payload.tags, ["billing"]);
  }],
  ["duplicate message ids are rejected", () => {
    const { store } = fixture();
    store.enqueue(message("a"));
    assert.throws(() => store.enqueue(message("a")));
  }],
  ["stopped worker does not make claims", async () => {
    const { store, worker } = fixture();
    store.enqueue(message("a"));
    const controller = new AbortController();
    controller.abort();
    assert.equal(await worker.drain(1, controller.signal), 0);
    assert.equal(store.read("a").state, "queued");
  }],
];
