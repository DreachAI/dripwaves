import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_15_dag_topo_scheduler";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const NODE_COUNT = 20_000;
const EDGE_COUNT = 100_000;
const EXPECTED_CHECKSUM = "c9096776_ok_20000";
const EXPECTED_PROBE_CHECKSUM = "ef921680_ok_1500";

function makeRng(seedInit) {
  let s = (seedInit >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

function generateDag(nodeCount, edgeCount, seed) {
  const rand = makeRng(seed);
  // Random permutation defines a guaranteed acyclic topological order
  const perm = new Int32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) perm[i] = i;
  for (let i = nodeCount - 1; i > 0; i--) {
    const j = rand() % (i + 1);
    const tmp = perm[i];
    perm[i] = perm[j];
    perm[j] = tmp;
  }

  const edgesFrom = new Int32Array(edgeCount);
  const edgesTo = new Int32Array(edgeCount);
  for (let e = 0; e < edgeCount; e++) {
    const a = rand() % (nodeCount - 1);
    // Keep edges spanning nearby & far layers for realistic DAG width
    const maxSpan = Math.min(nodeCount - 1 - a, 400);
    const b = a + 1 + (rand() % maxSpan);
    edgesFrom[e] = perm[a];
    edgesTo[e] = perm[b];
  }

  const priorities = new Int32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) {
    priorities[i] = (rand() % 1000) - 500;
  }

  return { nodeCount, edgesFrom, edgesTo, priorities };
}

function hashSchedule(res) {
  let h = 0x811c9dc5;
  h = Math.imul(h ^ (res.ok ? 1 : 0), 16777619) >>> 0;
  const order = res.order;
  for (let i = 0; i < order.length; i++) {
    h = Math.imul(h ^ order[i], 16777619) >>> 0;
  }
  return `${h.toString(16).padStart(8, "0")}_${res.ok ? "ok" : "cyc"}_${order.length}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { scheduleDag } = mod;

const dag = generateDag(NODE_COUNT, EDGE_COUNT, 0x1515d015);
const probeDag = generateDag(1500, 6000, 0x77cc33aa);

const probeChecksum = hashSchedule(scheduleDag(probeDag));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = hashSchedule(scheduleDag(dag));
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const res = scheduleDag(dag);
  const t1 = process.hrtime.bigint();
  const cs = hashSchedule(res);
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
const opsPerSec = (NODE_COUNT + EDGE_COUNT) / (p50 / 1000);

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
    workload_ops: NODE_COUNT + EDGE_COUNT,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
