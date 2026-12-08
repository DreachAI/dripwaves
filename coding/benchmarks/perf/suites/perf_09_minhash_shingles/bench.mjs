import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_09_minhash_shingles";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const WORKLOAD_DOCS = 5_000;
const K = 12;
const NUM_HASHES = 8;
const EXPECTED_CHECKSUM = "4d09df7f_5000_8";
const EXPECTED_PROBE_CHECKSUM = "0815f489_300_8";

function makeRng(seedInit) {
  let s = (seedInit >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

function generateWorkload(docCount, numHashes, seed) {
  const rand = makeRng(seed);
  const words = [
    "distributed", "systems", "typescript", "compiler", "latency", "throughput",
    "postgres", "indexing", "sharding", "consensus", "raft", "recruiting",
    "candidate", "pipeline", "vector", "embedding", "reranker", "benchmark",
    "memory", "cache", "scheduler", "worker", "streaming", "protocol",
  ];
  const docs = new Array(docCount);
  for (let i = 0; i < docCount; i++) {
    const wordCount = 16 + (rand() % 14);
    const parts = new Array(wordCount);
    for (let j = 0; j < wordCount; j++) {
      let w = words[rand() % words.length];
      if ((rand() & 7) === 0) w = w.toUpperCase();
      parts[j] = w;
    }
    docs[i] = "  " + parts.join((rand() & 3) === 0 ? "   " : " ") + "\n";
  }
  const seedsA = new Uint32Array(numHashes);
  const seedsB = new Uint32Array(numHashes);
  for (let m = 0; m < numHashes; m++) {
    seedsA[m] = (rand() | 1) >>> 0;
    seedsB[m] = rand() >>> 0;
  }
  return { docs, seedsA, seedsB };
}

function hashSigs(sigs) {
  let h = 0x811c9dc5;
  for (let i = 0; i < sigs.length; i++) {
    const s = sigs[i];
    for (let j = 0; j < s.length; j++) {
      h = Math.imul(h ^ s[j], 16777619) >>> 0;
    }
  }
  return `${h.toString(16).padStart(8, "0")}_${sigs.length}_${sigs[0]?.length ?? 0}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { computeMinHashSignatures } = mod;

const wl = generateWorkload(WORKLOAD_DOCS, NUM_HASHES, 0x9090d009);
const probe = generateWorkload(300, NUM_HASHES, 0x55aa33cc);

const probeChecksum = hashSigs(
  computeMinHashSignatures(probe.docs, K, NUM_HASHES, probe.seedsA, probe.seedsB)
);
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = hashSigs(
    computeMinHashSignatures(wl.docs, K, NUM_HASHES, wl.seedsA, wl.seedsB)
  );
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const out = computeMinHashSignatures(wl.docs, K, NUM_HASHES, wl.seedsA, wl.seedsB);
  const t1 = process.hrtime.bigint();
  const cs = hashSigs(out);
  if (cs !== lastChecksum) {
    console.error(`Non-deterministic checksum: ${cs} !== ${lastChecksum}`);
    process.exit(1);
  }
  if (EXPECTED_CHECKSUM !== "PENDING" && cs !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch: got ${cs}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
  timesMs.push(Number(t1 - t0) / 1e6);
}

timesMs.sort((a, b) => a - b);
const p50 = timesMs[Math.floor(timesMs.length / 2)];
const p95 = timesMs[Math.min(timesMs.length - 1, Math.ceil(timesMs.length * 0.95) - 1)];
const minMs = timesMs[0];
const opsPerSec = WORKLOAD_DOCS / (p50 / 1000);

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
    workload_ops: WORKLOAD_DOCS,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
