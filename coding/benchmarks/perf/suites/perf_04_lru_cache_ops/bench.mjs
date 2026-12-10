import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_04_lru_cache_ops";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const WORKLOAD_OPS = 200_000;
const CAPACITY = 1024;
const EXPECTED_CHECKSUM = "ec22eece_63067_1024";
const EXPECTED_PROBE_CHECKSUM = "f013f262_2795_64";

function generateOps(count, keySpace, seed) {
  let s = (seed >>> 0) || 1;
  const rand = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
  const opTypes = new Uint8Array(count); // 0=get, 1=set, 2=delete, 3=has
  const keys = new Int32Array(count);
  const vals = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const r = rand() % 100;
    opTypes[i] = r < 55 ? 0 : r < 90 ? 1 : r < 95 ? 2 : 3;
    // Skewed hot/cold key distribution
    const hot = (rand() % 100) < 70;
    keys[i] = hot ? rand() % Math.floor(keySpace * 0.25) : rand() % keySpace;
    vals[i] = (rand() & 0xffff) + 1;
  }
  return { opTypes, keys, vals };
}

function runOps(LruCache, cap, ops) {
  const cache = new LruCache(cap);
  const { opTypes, keys, vals } = ops;
  let h = 0x811c9dc5;
  let hits = 0;
  for (let i = 0; i < opTypes.length; i++) {
    const t = opTypes[i];
    const k = keys[i];
    if (t === 0) {
      const v = cache.get(k);
      if (v !== undefined) {
        hits++;
        h = Math.imul(h ^ v, 16777619) >>> 0;
      }
    } else if (t === 1) {
      cache.set(k, vals[i]);
    } else if (t === 2) {
      if (cache.delete(k)) h = Math.imul(h ^ (k + 17), 16777619) >>> 0;
    } else {
      if (cache.has(k)) h = Math.imul(h ^ (k + 31), 16777619) >>> 0;
    }
  }
  const finalKeys = cache.keys();
  for (let i = 0; i < finalKeys.length; i++) {
    h = Math.imul(h ^ finalKeys[i], 16777619) >>> 0;
  }
  return `${h.toString(16).padStart(8, "0")}_${hits}_${cache.size}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { LruCache } = mod;

const ops = generateOps(WORKLOAD_OPS, 4096, 0x4040a104);
const probeOps = generateOps(10_000, 300, 0x77aa5511);

const probeChecksum = runOps(LruCache, 64, probeOps);
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = runOps(LruCache, CAPACITY, ops);
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const cs = runOps(LruCache, CAPACITY, ops);
  const t1 = process.hrtime.bigint();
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
const opsPerSec = WORKLOAD_OPS / (p50 / 1000);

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
    workload_ops: WORKLOAD_OPS,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
