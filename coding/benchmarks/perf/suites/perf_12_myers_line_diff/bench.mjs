import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_12_myers_line_diff";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const WORKLOAD_LINES = 5_000;
const EXPECTED_CHECKSUM = "eq4908_del92_ins99_d191";
const EXPECTED_PROBE_CHECKSUM = "eq392_del8_ins7_d15";

function makeRng(seedInit) {
  let s = (seedInit >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

function generateFilePair(lineCount, seed) {
  const rand = makeRng(seed);
  const a = new Array(lineCount);
  for (let i = 0; i < lineCount; i++) {
    a[i] = `const line_${i} = compute(${i}, ${rand() % 1000}); // block ${i >> 4}`;
  }
  // Mutate ~2% of lines across the file (deletions, insertions, replacements)
  const b = [];
  for (let i = 0; i < lineCount; i++) {
    const r = rand() % 100;
    if (r === 0) {
      // delete line
      continue;
    } else if (r === 1) {
      // replace line
      b.push(`const line_${i}_v2 = computeV2(${i}, ${rand() % 1000});`);
    } else if (r === 2) {
      // insert extra line before keeping original
      b.push(`// inserted guard at ${i}`);
      b.push(a[i]);
    } else {
      b.push(a[i]);
    }
  }
  return { a, b };
}

/**
 * Verifies exact reconstruction of BOTH a and b AND returns deterministic
 * tie-break-independent checksum based on exact edit distance and lengths.
 */
function verifyAndChecksum(a, b, ops) {
  let ai = 0;
  let bi = 0;
  let deletes = 0;
  let inserts = 0;
  let equals = 0;

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op.op === "equal") {
      if (ai >= a.length || bi >= b.length || op.line !== a[ai] || op.line !== b[bi]) {
        throw new Error(`Invalid equal at op ${i}`);
      }
      ai++;
      bi++;
      equals++;
    } else if (op.op === "delete") {
      if (ai >= a.length || op.line !== a[ai]) {
        throw new Error(`Invalid delete at op ${i}`);
      }
      ai++;
      deletes++;
    } else if (op.op === "insert") {
      if (bi >= b.length || op.line !== b[bi]) {
        throw new Error(`Invalid insert at op ${i}`);
      }
      bi++;
      inserts++;
    } else {
      throw new Error(`Unknown op kind: ${op.op}`);
    }
  }
  if (ai !== a.length || bi !== b.length) {
    throw new Error(`Incomplete diff reconstruction: ai=${ai}/${a.length}, bi=${bi}/${b.length}`);
  }
  return `eq${equals}_del${deletes}_ins${inserts}_d${deletes + inserts}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { diffLines } = mod;

const mainPair = generateFilePair(WORKLOAD_LINES, 0x1212f012);
const probePair = generateFilePair(400, 0x99aabbcc);

const probeChecksum = verifyAndChecksum(probePair.a, probePair.b, diffLines(probePair.a, probePair.b));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = verifyAndChecksum(mainPair.a, mainPair.b, diffLines(mainPair.a, mainPair.b));
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const ops = diffLines(mainPair.a, mainPair.b);
  const t1 = process.hrtime.bigint();
  const cs = verifyAndChecksum(mainPair.a, mainPair.b, ops);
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
const opsPerSec = WORKLOAD_LINES / (p50 / 1000);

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
    workload_ops: WORKLOAD_LINES,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
