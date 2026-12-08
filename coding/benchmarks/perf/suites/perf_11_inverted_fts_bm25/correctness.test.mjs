import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { Bm25Index, runBm25Queries } = mod;

assert.equal(typeof Bm25Index, "function");
assert.equal(typeof runBm25Queries, "function");

// 1. Empty corpus & empty query
const empty = new Bm25Index([]);
assert.deepEqual(empty.search("rust", 5), []);

// 2. Hand-checked ranking, duplicate query terms, case-insensitivity, tie-breaking
const docs = [
  { id: 10, text: "Rust TypeScript systems programming" },
  { id: 2, text: "TypeScript TypeScript compiler latency" },
  { id: 5, text: "Python machine learning training" },
  { id: 1, text: "Rust systems" },
  { id: 3, text: "Rust systems" }, // identical to id=1 -> tie-break id asc
];

const idx = new Bm25Index(docs);
assert.deepEqual(idx.search("   !!!  ", 5), []);
assert.deepEqual(idx.search("unknownword", 5), []);

const res1 = idx.search("RUST rust systems", 3);
assert.equal(res1.length, 3);
// Docs 1 and 3 have exact same text (shorter than doc 10), so 1 then 3 then 10
assert.deepEqual(res1.map((h) => h.id), [1, 3, 10]);
assert.ok(Math.abs(res1[0].score - res1[1].score) < 1e-12);
assert.ok(res1[0].score > res1[2].score);

// 3. Differential test against exact BM25 formula on 200 random docs & 20 multi-term queries
let s = 0x11223344;
const rand = () => {
  s ^= s << 13;
  s ^= s >>> 17;
  s ^= s << 5;
  return s >>> 0;
};
const vocab = Array.from({ length: 40 }, (_, i) => `tok${i}`);
const fuzzDocs = Array.from({ length: 200 }, (_, i) => {
  const len = 5 + (rand() % 20);
  const words = [];
  for (let j = 0; j < len; j++) words.push(vocab[rand() % vocab.length]);
  return { id: 1000 + i, text: words.join(" ") };
});
const fuzzQueries = Array.from({ length: 20 }, () => {
  const qLen = 1 + (rand() % 4);
  const words = [];
  for (let j = 0; j < qLen; j++) words.push(vocab[rand() % vocab.length]);
  return words.join(" ");
});

const fuzzRes = runBm25Queries(fuzzDocs, fuzzQueries, 5);
const k1 = 1.2;
const b = 0.75;
const parsed = fuzzDocs.map((d) => {
  const toks = d.text.split(" ");
  const m = new Map();
  for (const t of toks) m.set(t, (m.get(t) ?? 0) + 1);
  return { id: d.id, len: toks.length, tf: m };
});
const avgdl = parsed.reduce((acc, d) => acc + d.len, 0) / parsed.length;

for (let qi = 0; qi < fuzzQueries.length; qi++) {
  const qTerms = [...new Set(fuzzQueries[qi].split(" "))];
  const expected = [];
  for (const d of parsed) {
    let sc = 0;
    for (const t of qTerms) {
      let df = 0;
      for (const x of parsed) if (x.tf.has(t)) df++;
      if (df === 0) continue;
      const tf = d.tf.get(t) ?? 0;
      if (tf === 0) continue;
      const idf = Math.log(1 + (parsed.length - df + 0.5) / (df + 0.5));
      sc += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (d.len / avgdl))));
    }
    if (sc > 0) expected.push({ id: d.id, score: sc });
  }
  expected.sort((a, bHit) => (bHit.score !== a.score ? bHit.score - a.score : a.id - bHit.id));
  const top = expected.slice(0, 5);
  assert.equal(fuzzRes[qi].length, top.length);
  for (let k = 0; k < top.length; k++) {
    assert.equal(fuzzRes[qi][k].id, top[k].id);
    assert.ok(Math.abs(fuzzRes[qi][k].score - top[k].score) < 1e-10);
  }
}

console.log(`PASS perf_11_inverted_fts_bm25 (${path.basename(target)})`);
