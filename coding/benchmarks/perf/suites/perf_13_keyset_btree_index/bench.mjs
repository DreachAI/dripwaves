import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_13_keyset_btree_index";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const INITIAL_ROWS = 50_000;
const OP_COUNT = 1_000;
const EXPECTED_CHECKSUM = "634f84d5_833_16610";
const EXPECTED_PROBE_CHECKSUM = "57717cf0_101_1893";

function makeRng(seedInit) {
  let s = (seedInit >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

function generateWorkload(rowCount, opCount, seed) {
  const rand = makeRng(seed);
  const tenantCount = 25;
  const initialRows = new Array(rowCount);
  for (let i = 0; i < rowCount; i++) {
    initialRows[i] = {
      id: i + 1,
      tenantId: (rand() % tenantCount) + 1,
      score: rand() % 10000,
      payload: `v_${i}`,
    };
  }

  const ops = new Array(opCount);
  let nextId = rowCount + 1;
  for (let i = 0; i < opCount; i++) {
    const r = rand() % 100;
    if (r < 82) {
      ops[i] = {
        kind: "query",
        tenantId: (rand() % tenantCount) + 1,
        cursor: (rand() & 3) === 0 ? null : { score: rand() % 10000, id: rand() % rowCount },
        limit: 20,
      };
    } else if (r < 95) {
      const updateExisting = (rand() & 1) === 0;
      const id = updateExisting ? (rand() % rowCount) + 1 : nextId++;
      ops[i] = {
        kind: "upsert",
        row: {
          id,
          tenantId: (rand() % tenantCount) + 1,
          score: rand() % 10000,
          payload: `mut_${i}`,
        },
      };
    } else {
      ops[i] = {
        kind: "delete",
        id: (rand() % rowCount) + 1,
      };
    }
  }
  return { initialRows, ops };
}

function hashPages(pages) {
  let h = 0x811c9dc5;
  let totalRows = 0;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    totalRows += page.length;
    for (let j = 0; j < page.length; j++) {
      const r = page[j];
      h = Math.imul(h ^ r.id, 16777619) >>> 0;
      h = Math.imul(h ^ r.score, 16777619) >>> 0;
    }
  }
  return `${h.toString(16).padStart(8, "0")}_${pages.length}_${totalRows}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { runKeysetWorkload } = mod;

const wl = generateWorkload(INITIAL_ROWS, OP_COUNT, 0x1313e013);
const probe = generateWorkload(3000, 120, 0x66118822);

const probeChecksum = hashPages(runKeysetWorkload(probe.initialRows, probe.ops));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = hashPages(runKeysetWorkload(wl.initialRows, wl.ops));
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const pages = runKeysetWorkload(wl.initialRows, wl.ops);
  const t1 = process.hrtime.bigint();
  const cs = hashPages(pages);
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
const opsPerSec = OP_COUNT / (p50 / 1000);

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
    workload_ops: OP_COUNT,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
