import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { computeMinHashSignatures, SHINGLE_BASE } = mod;

assert.equal(typeof computeMinHashSignatures, "function");
assert.equal(SHINGLE_BASE, 16777619);

const seedsA = new Uint32Array([2654435761, 2246822519, 3266489917, 668265263]);
const seedsB = new Uint32Array([374761393, 123456789, 987654321, 42424242]);

// 1. Short / empty docs return all 0xffffffff
const shortSigs = computeMinHashSignatures(["", "   ", "abc"], 5, 4, seedsA, seedsB);
for (const sig of shortSigs) {
  assert.deepEqual([...sig], [0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff]);
}

// 2. Whitespace/case normalization invariance
const normSigs = computeMinHashSignatures(
  ["  Hello   WORLD\t\nfoo BAR  ", "hello world foo bar"],
  5,
  4,
  seedsA,
  seedsB
);
assert.deepEqual([...normSigs[0]], [...normSigs[1]]);

// 3. Bit-exact verification against direct polynomial definition
const testDoc = "Staff Distributed Systems Engineer — Rust & TypeScript";
const k = 5;
const [actual] = computeMinHashSignatures([testDoc], k, 4, seedsA, seedsB);
const norm = testDoc.trim().toLowerCase().replace(/\s+/g, " ");
const expected = new Uint32Array(4).fill(0xffffffff);
for (let i = 0; i <= norm.length - k; i++) {
  let h = 0;
  for (let j = 0; j < k; j++) {
    h = (Math.imul(h, SHINGLE_BASE) + norm.charCodeAt(i + j)) >>> 0;
  }
  for (let m = 0; m < 4; m++) {
    const hv = (Math.imul(seedsA[m], h) + seedsB[m]) >>> 0;
    if (hv < expected[m]) expected[m] = hv;
  }
}
assert.deepEqual([...actual], [...expected]);

console.log(`PASS perf_09_minhash_shingles (${path.basename(target)})`);
