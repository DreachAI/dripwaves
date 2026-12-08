import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { LruCache } = mod;

assert.equal(typeof LruCache, "function");

// 1. Invalid capacity
assert.throws(() => new LruCache(-1), RangeError);
assert.throws(() => new LruCache(1.5), RangeError);

// 2. Zero capacity
const z = new LruCache(0);
z.set("a", 1);
assert.equal(z.size, 0);
assert.equal(z.get("a"), undefined);
assert.equal(z.has("a"), false);
assert.deepEqual(z.keys(), []);

// 3. Capacity 1
const one = new LruCache(1);
one.set("a", 10);
assert.equal(one.get("a"), 10);
one.set("b", 20);
assert.equal(one.size, 1);
assert.equal(one.get("a"), undefined);
assert.equal(one.get("b"), 20);
assert.equal(one.delete("b"), true);
assert.equal(one.size, 0);

// 4. Eviction order, has() does NOT promote, get() and set() DO promote
const c = new LruCache(3);
c.set("a", 1);
c.set("b", 2);
c.set("c", 3);
assert.deepEqual(c.keys(), ["a", "b", "c"]);
assert.equal(c.has("a"), true);
assert.deepEqual(c.keys(), ["a", "b", "c"], "has() must not alter LRU order");
assert.equal(c.get("a"), 1);
assert.deepEqual(c.keys(), ["b", "c", "a"]);
c.set("b", 20);
assert.deepEqual(c.keys(), ["c", "a", "b"]);
c.set("d", 4);
assert.equal(c.has("c"), false);
assert.deepEqual(c.keys(), ["a", "b", "d"]);
assert.equal(c.delete("b"), true);
assert.equal(c.delete("b"), false);
assert.deepEqual(c.keys(), ["a", "d"]);
c.set("e", 5);
c.set("f", 6);
assert.deepEqual(c.keys(), ["d", "e", "f"]);
c.clear();
assert.equal(c.size, 0);
assert.deepEqual(c.keys(), []);

// 5. Differential fuzz vs Map-based reference
let seed = 0xdeadbeef;
const rand = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed;
};
const cap = 17;
const dut = new LruCache(cap);
const ref = new Map();
for (let i = 0; i < 3000; i++) {
  const op = rand() % 10;
  const key = rand() % 35;
  if (op < 4) {
    const val = rand() % 10000;
    dut.set(key, val);
    if (ref.has(key)) ref.delete(key);
    else if (ref.size >= cap) ref.delete(ref.keys().next().value);
    ref.set(key, val);
  } else if (op < 8) {
    const actual = dut.get(key);
    let expected;
    if (ref.has(key)) {
      expected = ref.get(key);
      ref.delete(key);
      ref.set(key, expected);
    }
    assert.equal(actual, expected);
  } else if (op === 8) {
    assert.equal(dut.delete(key), ref.delete(key));
  } else {
    assert.equal(dut.has(key), ref.has(key));
  }
  assert.equal(dut.size, ref.size);
  if (i % 50 === 0) {
    assert.deepEqual(dut.keys(), [...ref.keys()]);
  }
}

console.log(`PASS perf_04_lru_cache_ops (${path.basename(target)})`);
