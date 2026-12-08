import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { KeysetTable, runKeysetWorkload } = mod;

assert.equal(typeof KeysetTable, "function");
assert.equal(typeof runKeysetWorkload, "function");

const initial = [
  { id: 1, tenantId: 1, score: 50, payload: "a" },
  { id: 2, tenantId: 1, score: 80, payload: "b" },
  { id: 3, tenantId: 1, score: 80, payload: "c" },
  { id: 4, tenantId: 1, score: 20, payload: "d" },
  { id: 5, tenantId: 2, score: 99, payload: "e" },
];

const t = new KeysetTable(initial);
// Page 1: (80,3), (80,2)
const p1 = t.queryPage(1, null, 2);
assert.deepEqual(p1.map((r) => r.id), [3, 2]);
// Page 2 using cursor from last row of p1: (50,1), (20,4)
const p2 = t.queryPage(1, { score: p1[1].score, id: p1[1].id }, 2);
assert.deepEqual(p2.map((r) => r.id), [1, 4]);
// Page 3 empty
assert.deepEqual(t.queryPage(1, { score: 20, id: 4 }, 2), []);

// Upsert changing score & moving across tenants
t.upsert({ id: 4, tenantId: 1, score: 95, payload: "d2" });
t.upsert({ id: 5, tenantId: 1, score: 80, payload: "e2" });
assert.deepEqual(t.queryPage(1, null, 5).map((r) => r.id), [4, 5, 3, 2, 1]);
assert.deepEqual(t.queryPage(2, null, 5), []);

// Delete
assert.equal(t.delete(3), true);
assert.equal(t.delete(3), false);
assert.deepEqual(t.queryPage(1, null, 5).map((r) => r.id), [4, 5, 2, 1]);

// Differential fuzz against naive reference across chunk splits & deletes
let s = 0x1313abcd;
const rand = () => {
  s ^= s << 13;
  s ^= s >>> 17;
  s ^= s << 5;
  return s >>> 0;
};
const initRows = Array.from({ length: 600 }, (_, i) => ({
  id: i + 1,
  tenantId: (rand() % 3) + 1,
  score: rand() % 200,
  payload: `p_${i}`,
}));
const dut = new KeysetTable(initRows);
const ref = new Map(initRows.map((r) => [r.id, r]));

for (let step = 0; step < 500; step++) {
  const kind = rand() % 10;
  if (kind < 3) {
    const row = {
      id: (rand() % 700) + 1,
      tenantId: (rand() % 3) + 1,
      score: rand() % 200,
      payload: `u_${step}`,
    };
    dut.upsert(row);
    ref.set(row.id, row);
  } else if (kind === 3) {
    const id = (rand() % 700) + 1;
    assert.equal(dut.delete(id), ref.delete(id));
  } else {
    const tid = (rand() % 3) + 1;
    const cursor = (rand() & 1) === 0 ? null : { score: rand() % 200, id: rand() % 700 };
    const limit = 1 + (rand() % 25);
    const actual = dut.queryPage(tid, cursor, limit);
    const expected = [...ref.values()]
      .filter(
        (r) =>
          r.tenantId === tid &&
          (cursor === null || r.score < cursor.score || (r.score === cursor.score && r.id < cursor.id))
      )
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : b.id - a.id))
      .slice(0, limit);
    assert.deepEqual(actual, expected);
  }
}

console.log(`PASS perf_13_keyset_btree_index (${path.basename(target)})`);
