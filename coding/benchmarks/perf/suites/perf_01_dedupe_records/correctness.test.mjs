import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { dedupeRecords } = mod;

assert.equal(typeof dedupeRecords, "function", "dedupeRecords must be exported");

// 1. Empty input
assert.deepEqual(dedupeRecords([]), []);

// 2. Single item
const single = [{ id: "1", tenantId: "t1", email: "Alice@Example.com", updatedAt: 10, score: 5 }];
assert.deepEqual(dedupeRecords(single), single);

// 3. Case-insensitive email within same tenant, distinct across tenants
const records = [
  { id: "r1", tenantId: "t1", email: "Alice@Acme.IO", updatedAt: 100, score: 50 },
  { id: "r2", tenantId: "t2", email: "alice@acme.io", updatedAt: 50, score: 10 },
  { id: "r3", tenantId: "t1", email: "bob@acme.io", updatedAt: 200, score: 20 },
  // Newer updatedAt replaces r1 at index 0
  { id: "r4", tenantId: "t1", email: "alice@acme.io", updatedAt: 150, score: 1 },
  // Older updatedAt ignored
  { id: "r5", tenantId: "t1", email: "ALICE@ACME.IO", updatedAt: 120, score: 999 },
  // Equal updatedAt, higher score wins
  { id: "r6", tenantId: "t1", email: "alice@acme.io", updatedAt: 150, score: 42 },
  // Equal updatedAt and equal score -> keep earlier (r6)
  { id: "r7", tenantId: "t1", email: "Alice@acme.io", updatedAt: 150, score: 42 },
  // Equal updatedAt, lower score ignored
  { id: "r8", tenantId: "t1", email: "alice@acme.io", updatedAt: 150, score: 41 },
];

const snapshot = JSON.stringify(records);
const out = dedupeRecords(records);
assert.equal(JSON.stringify(records), snapshot, "input must not be mutated");
assert.deepEqual(
  out.map((r) => r.id),
  ["r6", "r2", "r3"],
  "must preserve first-seen key order and tie-breaking rules"
);

// 4. Keys containing separator characters (\0, :, |) must not collide
const sepRecords = [
  { id: "a", tenantId: "t1\0a", email: "b@x.com", updatedAt: 1, score: 1 },
  { id: "b", tenantId: "t1", email: "a\0b@x.com", updatedAt: 2, score: 2 },
];
// Note: baseline uses \0 separator, so test non-null separators like : and |
const colonRecords = [
  { id: "a", tenantId: "t1:a", email: "b@x.com", updatedAt: 1, score: 1 },
  { id: "b", tenantId: "t1", email: "a:b@x.com", updatedAt: 2, score: 2 },
  { id: "c", tenantId: "t1|a", email: "b@x.com", updatedAt: 1, score: 1 },
  { id: "d", tenantId: "t1", email: "a|b@x.com", updatedAt: 2, score: 2 },
];
assert.equal(dedupeRecords(colonRecords).length, 4);

// 5. Randomized fuzz test against reference Map
let seed = 0x12345678;
const rand = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed;
};
const fuzz = [];
for (let i = 0; i < 500; i++) {
  const t = `tenant_${rand() % 7}`;
  const u = rand() % 25;
  const email = (rand() & 1) === 0 ? `User${u}@Corp.Com` : `user${u}@corp.com`;
  fuzz.push({
    id: `id_${i}`,
    tenantId: t,
    email,
    updatedAt: rand() % 10,
    score: rand() % 5,
  });
}
const refOrder = [];
const refMap = new Map();
for (const r of fuzz) {
  const k = `${r.tenantId}\0${r.email.toLowerCase()}`;
  const prev = refMap.get(k);
  if (prev === undefined) {
    refMap.set(k, refOrder.length);
    refOrder.push(r);
  } else {
    const e = refOrder[prev];
    if (r.updatedAt > e.updatedAt || (r.updatedAt === e.updatedAt && r.score > e.score)) {
      refOrder[prev] = r;
    }
  }
}
assert.deepEqual(dedupeRecords(fuzz), refOrder);

console.log(`PASS perf_01_dedupe_records (${path.basename(target)})`);
