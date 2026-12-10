import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { scheduleDag } = mod;

assert.equal(typeof scheduleDag, "function");

// 1. Empty graph
const r0 = scheduleDag({
  nodeCount: 0,
  edgesFrom: new Int32Array(0),
  edgesTo: new Int32Array(0),
  priorities: new Int32Array(0),
});
assert.equal(r0.ok, true);
assert.equal(r0.order.length, 0);

// 2. Priority & tie-breaking (highest priority first, tie-break smallest nodeId)
// Edges: 0 -> 2, 1 -> 2, 2 -> 3, 2 -> 4
// Priorities: [10, 10, 50, 5, 20]
// Step 0: ready={0(10), 1(10)} -> pick 0 (smaller id)
// Step 1: ready={1(10)} -> pick 1 -> unlocks 2(50)
// Step 2: ready={2(50)} -> pick 2 -> unlocks 3(5), 4(20)
// Step 3: ready={3(5), 4(20)} -> pick 4
// Step 4: ready={3(5)} -> pick 3
const r1 = scheduleDag({
  nodeCount: 5,
  edgesFrom: new Int32Array([0, 1, 2, 2]),
  edgesTo: new Int32Array([2, 2, 3, 4]),
  priorities: new Int32Array([10, 10, 50, 5, 20]),
});
assert.equal(r1.ok, true);
assert.deepEqual([...r1.order], [0, 1, 2, 4, 3]);

// 3. Duplicate edges handled cleanly
const rDup = scheduleDag({
  nodeCount: 3,
  edgesFrom: new Int32Array([0, 0, 1]),
  edgesTo: new Int32Array([2, 2, 2]),
  priorities: new Int32Array([1, 5, 100]),
});
assert.equal(rDup.ok, true);
assert.deepEqual([...rDup.order], [1, 0, 2]);

// 4. Cycle detection
const rCyc = scheduleDag({
  nodeCount: 4,
  edgesFrom: new Int32Array([0, 1, 2, 3]),
  edgesTo: new Int32Array([1, 2, 3, 1]),
  priorities: new Int32Array([10, 20, 30, 40]),
});
assert.equal(rCyc.ok, false);
assert.equal(rCyc.order.length, 0);

// 5. Negative priorities
const rNeg = scheduleDag({
  nodeCount: 3,
  edgesFrom: new Int32Array([]),
  edgesTo: new Int32Array([]),
  priorities: new Int32Array([-100, -5, -5]),
});
assert.equal(rNeg.ok, true);
assert.deepEqual([...rNeg.order], [1, 2, 0]);

console.log(`PASS perf_15_dag_topo_scheduler (${path.basename(target)})`);
