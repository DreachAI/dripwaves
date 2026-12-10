import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_11_inverted_fts_bm25";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const DOC_COUNT = 10_000;
const QUERY_COUNT = 200;
const TOP_K = 10;
const EXPECTED_CHECKSUM = "b303ad08_1800_18000";
const EXPECTED_PROBE_CHECKSUM = "d2438193_30_300";

function makeRng(seedInit) {
  let s = (seedInit >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

function generateCorpus(docCount, queryCount, seed) {
  const rand = makeRng(seed);
  // Zipf-like vocabulary: 800 terms where lower indices are more frequent
  const vocabSize = 800;
  const vocab = Array.from({ length: vocabSize }, (_, i) => `term${i}`);
  const pickWord = () => {
    const u = (rand() % 10000) / 10000;
    const idx = Math.floor(vocabSize * (u * u * u));
    return vocab[idx];
  };

  const docs = new Array(docCount);
  for (let i = 0; i < docCount; i++) {
    const len = 12 + (rand() % 18);
    const words = new Array(len);
    for (let j = 0; j < len; j++) words[j] = pickWord();
    docs[i] = { id: i + 1, text: words.join(" ") };
  }

  const queries = new Array(queryCount);
  for (let i = 0; i < queryCount; i++) {
    const qLen = 2 + (rand() % 4);
    const words = new Array(qLen);
    for (let j = 0; j < qLen; j++) {
      // Mix of rarer and common terms
      words[j] = vocab[50 + (rand() % (vocabSize - 50))];
    }
    queries[i] = words.join(" ");
  }

  return { docs, queries };
}

function hashResults(allHits) {
  let h = 0x811c9dc5;
  let totalHits = 0;
  for (let i = 0; i < allHits.length; i++) {
    const hits = allHits[i];
    totalHits += hits.length;
    for (let j = 0; j < hits.length; j++) {
      const hit = hits[j];
      h = Math.imul(h ^ hit.id, 16777619) >>> 0;
      const quantized = Math.round(hit.score * 10000);
      h = Math.imul(h ^ quantized, 16777619) >>> 0;
    }
  }
  return `${h.toString(16).padStart(8, "0")}_${allHits.length}_${totalHits}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { Bm25Index } = mod;

const { docs } = generateCorpus(DOC_COUNT, 0, 0x1111a011);
// Generate distinct query batches per iteration to prevent cross-iteration query memoization
const warmupBatches = Array.from({ length: WARMUP_ITERS }, (_, b) =>
  generateCorpus(0, QUERY_COUNT, 0x22220000 + b).queries
);
const measureBatches = Array.from({ length: MEASURE_ITERS }, (_, b) =>
  generateCorpus(0, QUERY_COUNT, 0x33330000 + b).queries
);
const probe = generateCorpus(800, 30, 0x557799bb);

const probeIdx = new Bm25Index(probe.docs);
const probeChecksum = hashResults(probe.queries.map((q) => probeIdx.search(q, TOP_K)));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

const index = new Bm25Index(docs);

for (let i = 0; i < WARMUP_ITERS; i++) {
  const qs = warmupBatches[i];
  for (let q = 0; q < QUERY_COUNT; q++) index.search(qs[q], TOP_K);
}

const timesMs = [];
let combinedHash = 0x811c9dc5;
let totalMeasureHits = 0;
for (let i = 0; i < MEASURE_ITERS; i++) {
  const qs = measureBatches[i];
  const t0 = process.hrtime.bigint();
  const res = new Array(QUERY_COUNT);
  for (let q = 0; q < QUERY_COUNT; q++) {
    res[q] = index.search(qs[q], TOP_K);
  }
  const t1 = process.hrtime.bigint();
  const cs = hashResults(res);
  for (let j = 0; j < cs.length; j++) {
    combinedHash = Math.imul(combinedHash ^ cs.charCodeAt(j), 16777619) >>> 0;
  }
  for (let q = 0; q < res.length; q++) totalMeasureHits += res[q].length;
  timesMs.push(Number(t1 - t0) / 1e6);
}

const lastChecksum = `${combinedHash.toString(16).padStart(8, "0")}_${MEASURE_ITERS * QUERY_COUNT}_${totalMeasureHits}`;
if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
  console.error(`Checksum mismatch: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
  process.exit(1);
}

timesMs.sort((a, b) => a - b);
const p50 = timesMs[Math.floor(timesMs.length / 2)];
const p95 = timesMs[Math.min(timesMs.length - 1, Math.ceil(timesMs.length * 0.95) - 1)];
const minMs = timesMs[0];
const opsPerSec = QUERY_COUNT / (p50 / 1000);

console.log(
  JSON.stringify({
    task_id: TASK_ID,
    target: path.basename(targetArg),
    warmup_iters: WARMUP_ITERS,
    measure_iters: MEASURE_ITERS,
    p50_ms: Number(p50.toFixed(4)),
    p95_ms: Number(p95.toFixed(4)),
    min_ms: Number(minMs.toFixed(4)),
    ops_per_sec: Number(opsPerSec.toFixed(1)),
    workload_ops: QUERY_COUNT,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
