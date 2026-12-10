import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_01_dedupe_records";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const WORKLOAD_SIZE = 50_000;
const EXPECTED_CHECKSUM = "5edd1e245f669515_300";
const EXPECTED_PROBE_CHECKSUM = "81257b68288993e1_400";

function makeRng(seedInit) {
  let s = seedInit >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}

function generateRecords(count, uniqueKeys, seed) {
  const rand = makeRng(seed);
  const tenants = Array.from({ length: 25 }, (_, i) => `ws_${i.toString().padStart(2, "0")}`);
  const emailsPerTenant = Math.max(1, Math.floor(uniqueKeys / tenants.length));
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const tIdx = rand() % tenants.length;
    const eIdx = rand() % emailsPerTenant;
    const upper = (rand() & 3) === 0;
    const email = upper
      ? `Lead.User${eIdx}@Company${tIdx}.COM`
      : `lead.user${eIdx}@company${tIdx}.com`;
    out[i] = {
      id: `rec_${i}`,
      tenantId: tenants[tIdx],
      email,
      updatedAt: 1700000000 + (rand() % 5000),
      score: rand() % 1000,
    };
  }
  return out;
}

function hashRecords(records) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const s = r.id;
    for (let j = 0; j < s.length; j++) {
      h1 = Math.imul(h1 ^ s.charCodeAt(j), 16777619) >>> 0;
    }
    h2 = Math.imul(h2 ^ r.updatedAt, 2246822519) >>> 0;
    h2 = Math.imul(h2 ^ r.score, 3266489917) >>> 0;
  }
  return (
    h1.toString(16).padStart(8, "0") +
    h2.toString(16).padStart(8, "0") +
    "_" +
    records.length
  );
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { dedupeRecords } = mod;

const records = generateRecords(WORKLOAD_SIZE, 300, 0x51a7f001);
const probeRecords = generateRecords(4000, 400, 0x99887766);

// Probe check (anti-hardcode)
const probeChecksum = hashRecords(dedupeRecords(probeRecords));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

// Warmup
let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  const out = dedupeRecords(records);
  lastChecksum = hashRecords(out);
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

// Measure
const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const out = dedupeRecords(records);
  const t1 = process.hrtime.bigint();
  const cs = hashRecords(out);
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
const opsPerSec = WORKLOAD_SIZE / (p50 / 1000);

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
    workload_ops: WORKLOAD_SIZE,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
