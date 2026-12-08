import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { createRingBuffer } = await import(target);

function mustCreate(cap, policy) {
  const res = createRingBuffer(cap, policy);
  assert.equal(res.ok, true, `expected ok ring buffer, got ${JSON.stringify(res)}`);
  return res.value;
}

test("rejects zero, negative, and non-integer capacity", () => {
  assert.deepEqual(createRingBuffer(0, "Reject"), { ok: false, error: "ZeroCapacity" });
  assert.deepEqual(createRingBuffer(-3, "Overwrite"), { ok: false, error: "ZeroCapacity" });
  assert.deepEqual(createRingBuffer(2.5, "Reject"), { ok: false, error: "ZeroCapacity" });
});

test("empty buffer invariants", () => {
  const rb = mustCreate(4, "Reject");
  assert.equal(rb.capacity(), 4);
  assert.equal(rb.len(), 0);
  assert.equal(rb.isEmpty(), true);
  assert.equal(rb.isFull(), false);
  assert.deepEqual(rb.peek(), { some: false });
  assert.deepEqual(rb.peekBack(), { some: false });
  assert.deepEqual(rb.pop(), { some: false });
  assert.deepEqual(rb.get(0), { some: false });
  assert.deepEqual(rb.toArray(), []);
});

test("Reject policy returns BufferFull without mutating existing items", () => {
  const rb = mustCreate(2, "Reject");
  assert.deepEqual(rb.push("a"), { ok: true, value: { kind: "Pushed" } });
  assert.deepEqual(rb.push("b"), { ok: true, value: { kind: "Pushed" } });
  assert.equal(rb.isFull(), true);
  assert.deepEqual(rb.push("c"), { ok: false, error: "BufferFull" });
  assert.deepEqual(rb.toArray(), ["a", "b"]);
  assert.deepEqual(rb.pop(), { some: true, value: "a" });
  assert.deepEqual(rb.push("c"), { ok: true, value: { kind: "Pushed" } });
  assert.deepEqual(rb.toArray(), ["b", "c"]);
});

test("Overwrite policy evicts oldest and returns evicted element", () => {
  const rb = mustCreate(3, "Overwrite");
  assert.deepEqual(rb.push(1), { ok: true, value: { kind: "Pushed" } });
  assert.deepEqual(rb.push(2), { ok: true, value: { kind: "Pushed" } });
  assert.deepEqual(rb.push(3), { ok: true, value: { kind: "Pushed" } });
  assert.deepEqual(rb.push(4), { ok: true, value: { kind: "Overwritten", evicted: 1 } });
  assert.deepEqual(rb.push(5), { ok: true, value: { kind: "Overwritten", evicted: 2 } });
  assert.deepEqual(rb.toArray(), [3, 4, 5]);
  assert.deepEqual(rb.peek(), { some: true, value: 3 });
  assert.deepEqual(rb.peekBack(), { some: true, value: 5 });
});

test("capacity 1 works in both Reject and Overwrite modes", () => {
  const r1 = mustCreate(1, "Reject");
  assert.deepEqual(r1.push("x"), { ok: true, value: { kind: "Pushed" } });
  assert.deepEqual(r1.push("y"), { ok: false, error: "BufferFull" });
  assert.deepEqual(r1.pop(), { some: true, value: "x" });
  assert.equal(r1.isEmpty(), true);

  const r2 = mustCreate(1, "Overwrite");
  assert.deepEqual(r2.push("x"), { ok: true, value: { kind: "Pushed" } });
  assert.deepEqual(r2.push("y"), { ok: true, value: { kind: "Overwritten", evicted: "x" } });
  assert.deepEqual(r2.peek(), { some: true, value: "y" });
  assert.deepEqual(r2.peekBack(), { some: true, value: "y" });
});

test("random access get(index) works across wraparound boundaries", () => {
  const rb = mustCreate(4, "Overwrite");
  for (let i = 1; i <= 7; i += 1) {
    rb.push(i * 10);
  }
  // Contains [40, 50, 60, 70] wrapped around
  assert.deepEqual(rb.get(0), { some: true, value: 40 });
  assert.deepEqual(rb.get(1), { some: true, value: 50 });
  assert.deepEqual(rb.get(2), { some: true, value: 60 });
  assert.deepEqual(rb.get(3), { some: true, value: 70 });
  assert.deepEqual(rb.get(4), { some: false });
  assert.deepEqual(rb.get(-1), { some: false });
});

test("drain() without argument drains entire buffer in FIFO order", () => {
  const rb = mustCreate(4, "Overwrite");
  for (const n of [1, 2, 3, 4, 5, 6]) rb.push(n);
  assert.deepEqual(rb.drain(), [3, 4, 5, 6]);
  assert.equal(rb.isEmpty(), true);
  assert.equal(rb.len(), 0);
  assert.deepEqual(rb.drain(), []);
});

test("drain(maxCount) drains exact prefix and leaves remainder intact", () => {
  const rb = mustCreate(5, "Reject");
  for (const ch of ["a", "b", "c", "d"]) rb.push(ch);
  assert.deepEqual(rb.drain(0), []);
  assert.equal(rb.len(), 4);
  assert.deepEqual(rb.drain(2), ["a", "b"]);
  assert.deepEqual(rb.toArray(), ["c", "d"]);
  assert.deepEqual(rb.drain(10), ["c", "d"]);
  assert.equal(rb.isEmpty(), true);
});

test("stores falsy values (0, false, empty string, null, undefined) without losing presence", () => {
  const rb = mustCreate(5, "Reject");
  rb.push(0);
  rb.push(false);
  rb.push("");
  rb.push(null);
  rb.push(undefined);
  assert.equal(rb.len(), 5);
  assert.deepEqual(rb.get(0), { some: true, value: 0 });
  assert.deepEqual(rb.get(1), { some: true, value: false });
  assert.deepEqual(rb.get(2), { some: true, value: "" });
  assert.deepEqual(rb.get(3), { some: true, value: null });
  assert.deepEqual(rb.get(4), { some: true, value: undefined });
  assert.deepEqual(rb.drain(), [0, false, "", null, undefined]);
});

test("clear resets buffer and allows clean reuse", () => {
  const rb = mustCreate(3, "Overwrite");
  rb.push(1);
  rb.push(2);
  rb.push(3);
  rb.push(4);
  rb.clear();
  assert.equal(rb.len(), 0);
  assert.equal(rb.isEmpty(), true);
  assert.deepEqual(rb.peek(), { some: false });
  rb.push(99);
  assert.deepEqual(rb.toArray(), [99]);
});

test("interleaved push/pop cycles maintain exact FIFO order over many wraps", () => {
  const rb = mustCreate(3, "Reject");
  let nextPush = 0;
  let nextExpect = 0;
  for (let round = 0; round < 50; round += 1) {
    assert.equal(rb.push(nextPush++).ok, true);
    assert.equal(rb.push(nextPush++).ok, true);
    assert.deepEqual(rb.pop(), { some: true, value: nextExpect++ });
    assert.deepEqual(rb.pop(), { some: true, value: nextExpect++ });
  }
  assert.equal(rb.isEmpty(), true);
});

test("toArray is non-destructive and returns fresh copy", () => {
  const rb = mustCreate(3, "Reject");
  rb.push(10);
  rb.push(20);
  const snap = rb.toArray();
  snap.push(999);
  assert.deepEqual(rb.toArray(), [10, 20]);
  assert.equal(rb.len(), 2);
});

test("peek and peekBack agree on single-element buffer after wraparound", () => {
  const rb = mustCreate(3, "Reject");
  rb.push(1);
  rb.push(2);
  rb.pop();
  rb.pop();
  rb.push(42);
  assert.deepEqual(rb.peek(), { some: true, value: 42 });
  assert.deepEqual(rb.peekBack(), { some: true, value: 42 });
});

test("overwrite on falsy evicted value reports exact evicted value", () => {
  const rb = mustCreate(2, "Overwrite");
  rb.push(0);
  rb.push(false);
  assert.deepEqual(rb.push(1), { ok: true, value: { kind: "Overwritten", evicted: 0 } });
  assert.deepEqual(rb.push(2), { ok: true, value: { kind: "Overwritten", evicted: false } });
});

test("drain with negative maxCount drains zero items", () => {
  const rb = mustCreate(3, "Reject");
  rb.push("a");
  rb.push("b");
  assert.deepEqual(rb.drain(-5), []);
  assert.deepEqual(rb.toArray(), ["a", "b"]);
});
