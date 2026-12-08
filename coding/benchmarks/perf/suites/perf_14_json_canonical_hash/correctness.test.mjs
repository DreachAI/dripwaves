import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { canonicalJson, canonicalHash, canonicalHashBatch } = mod;

assert.equal(typeof canonicalJson, "function");
assert.equal(typeof canonicalHash, "function");
assert.equal(typeof canonicalHashBatch, "function");

function refFnv64(str) {
  const bytes = new TextEncoder().encode(str);
  let h = 0xcbf29ce484222325n;
  for (const b of bytes) {
    h ^= BigInt(b);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}

// 1. Key-order invariance, undefined omission, -0 normalization, NaN/Infinity -> null
const a = { z: 1, a: -0, m: undefined, b: [true, false, null, Number.NaN, undefined] };
const b = { b: [true, false, null, null, null], a: 0, z: 1 };
assert.equal(canonicalJson(a), '{"a":0,"b":[true,false,null,null,null],"z":1}');
assert.equal(canonicalJson(a), canonicalJson(b));
assert.equal(canonicalHash(a), canonicalHash(b));
assert.equal(canonicalHash(a), refFnv64(canonicalJson(a)));

// 2. Escapes, control chars, multi-byte UTF-8 & surrogate pairs (emoji)
const tricky = {
  emoji: "héllo 🚀 日本語",
  ctrl: "line1\n\t\r\b\f\"\\\u0001\u001f",
  nums: [-42, 0, 123456789, 3.14159, -0.001],
  nested: { c: 3, a: { y: 2, x: 1 }, b: [] },
};
const cj = canonicalJson(tricky);
assert.equal(canonicalHash(tricky), refFnv64(cj));

// 3. Batch hashing
const batch = [a, b, tricky, null, 0, "abc", []];
const hashes = canonicalHashBatch(batch);
assert.deepEqual(
  hashes,
  batch.map((v) => refFnv64(canonicalJson(v)))
);

console.log(`PASS perf_14_json_canonical_hash (${path.basename(target)})`);
