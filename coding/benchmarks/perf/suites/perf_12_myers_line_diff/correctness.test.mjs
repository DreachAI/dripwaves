import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { diffLines } = mod;

assert.equal(typeof diffLines, "function");

function verifyDiff(a, b, ops, expectedEditDistance) {
  const recA = [];
  const recB = [];
  let edits = 0;
  for (const op of ops) {
    if (op.op === "equal") {
      recA.push(op.line);
      recB.push(op.line);
    } else if (op.op === "delete") {
      recA.push(op.line);
      edits++;
    } else if (op.op === "insert") {
      recB.push(op.line);
      edits++;
    } else {
      assert.fail(`Invalid op kind: ${op.op}`);
    }
  }
  assert.deepEqual(recA, a, "diff must reconstruct input A");
  assert.deepEqual(recB, b, "diff must reconstruct input B");
  if (expectedEditDistance !== undefined) {
    assert.equal(edits, expectedEditDistance, "diff must achieve exact minimum edit distance");
  }
  return edits;
}

// 1. Edge cases: empty, identical, all-insert, all-delete, completely disjoint
verifyDiff([], [], diffLines([], []), 0);
verifyDiff(["a", "b"], ["a", "b"], diffLines(["a", "b"], ["a", "b"]), 0);
verifyDiff([], ["x", "y"], diffLines([], ["x", "y"]), 2);
verifyDiff(["x", "y"], [], diffLines(["x", "y"], []), 2);
verifyDiff(["a", "b"], ["c", "d"], diffLines(["a", "b"], ["c", "d"]), 4);

// 2. Classic Myers paper example: ABCABBA -> CBABAC (min edit distance = 5)
const exA = ["A", "B", "C", "A", "B", "B", "A"];
const exB = ["C", "B", "A", "B", "A", "C"];
verifyDiff(exA, exB, diffLines(exA, exB), 5);

// 3. Random differential tests against reference LCS edit distance
let s = 0x77771234;
const rand = () => {
  s ^= s << 13;
  s ^= s >>> 17;
  s ^= s << 5;
  return s >>> 0;
};
function lcsEditDist(a, b) {
  const n = a.length;
  const m = b.length;
  const dp = new Int32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * (m + 1) + j] =
        a[i] === b[j]
          ? dp[(i + 1) * (m + 1) + j + 1] + 1
          : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1]);
    }
  }
  return n + m - 2 * dp[0];
}

const syms = ["L0", "L1", "L2", "L3", "L4", "L5"];
for (let t = 0; t < 30; t++) {
  const a = Array.from({ length: 15 + (rand() % 30) }, () => syms[rand() % syms.length]);
  const b = Array.from({ length: 15 + (rand() % 30) }, () => syms[rand() % syms.length]);
  const expectedD = lcsEditDist(a, b);
  verifyDiff(a, b, diffLines(a, b), expectedD);
}

console.log(`PASS perf_12_myers_line_diff (${path.basename(target)})`);
