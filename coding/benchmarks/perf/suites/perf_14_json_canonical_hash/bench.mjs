import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_14_json_canonical_hash";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const WORKLOAD_OBJECTS = 30_000;
const EXPECTED_CHECKSUM = "eff5c779_30000_9a69320668e7d9aa";
const EXPECTED_PROBE_CHECKSUM = "9642a8b6_1000_a3d732a1b557c1ba";

function makeRng(seedInit) {
  let s = (seedInit >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

function generateObjects(count, seed) {
  const rand = makeRng(seed);
  const statuses = ["pending", "queued", "delivered", "failed"];
  const regions = ["us-west-1", "us-east-1", "eu-central-1", "ap-south-1"];
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = {
      timestamp: 1700000000 + i,
      workspaceId: `ws_${rand() % 100}`,
      status: statuses[rand() % statuses.length],
      meta: {
        region: regions[rand() % regions.length],
        retries: rand() % 5,
        debug: (rand() & 3) === 0 ? undefined : `trace\\${i}\n"ok"`,
        flags: { dryRun: (rand() & 1) === 0, priority: (rand() % 10) - 5 },
      },
      tags: [`t${rand() % 50}`, `g${rand() % 20}`],
      score: ((rand() % 1000) / 10),
      active: (rand() & 1) === 0,
    };
  }
  return out;
}

function digestHashes(hashes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < hashes.length; i++) {
    const s = hashes[i];
    for (let j = 0; j < s.length; j++) {
      h = Math.imul(h ^ s.charCodeAt(j), 16777619) >>> 0;
    }
  }
  return `${h.toString(16).padStart(8, "0")}_${hashes.length}_${hashes[0]}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { canonicalHashBatch } = mod;

const items = generateObjects(WORKLOAD_OBJECTS, 0x1414a014);
const probeItems = generateObjects(1000, 0x33445566);

const probeChecksum = digestHashes(canonicalHashBatch(probeItems));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = digestHashes(canonicalHashBatch(items));
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const hashes = canonicalHashBatch(items);
  const t1 = process.hrtime.bigint();
  const cs = digestHashes(hashes);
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
const opsPerSec = WORKLOAD_OBJECTS / (p50 / 1000);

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
    workload_ops: WORKLOAD_OBJECTS,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
