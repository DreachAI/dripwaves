import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_02_log_line_scanner";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 11;
const WORKLOAD_LINES = 100_000;
const EXPECTED_CHECKSUM = "9e70fd3d_1833_786672";
const EXPECTED_PROBE_CHECKSUM = "fce7104b_100_42609";

function makeRng(seedInit) {
  let s = (seedInit >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

function generateLogs(lineCount, seed) {
  const rand = makeRng(seed);
  const levels = ["INFO", "INFO", "INFO", "INFO", "DEBUG", "DEBUG", "WARN", "ERROR"];
  const services = ["auth", "gateway", "billing", "search", "mailer", "billing-v2", "ingest", "worker"];
  const statuses = [200, 200, 200, 201, 204, 400, 429, 500, 502, 503];
  const parts = new Array(lineCount);
  for (let i = 0; i < lineCount; i++) {
    const lv = levels[rand() % levels.length];
    const svc = services[rand() % services.length];
    const lat = 5 + (rand() % 600);
    const st = statuses[rand() % statuses.length];
    parts[i] = `2026-12-07T12:00:00Z level=${lv} service=${svc} reqId=req_${i} latencyMs=${lat} status=${st} msg="ok"`;
  }
  return parts.join("\n") + "\n";
}

function hashResult(res) {
  let h = 0x811c9dc5;
  const mix = (v) => {
    h = Math.imul(h ^ (v >>> 0), 16777619) >>> 0;
  };
  mix(res.totalLines);
  mix(res.matchedCount);
  mix(res.errorCount);
  mix(res.totalLatencyMs);
  mix(res.maxLatencyMs);
  for (let i = 0; i < res.entries.length; i++) {
    const e = res.entries[i];
    for (let j = 0; j < e.reqId.length; j++) mix(e.reqId.charCodeAt(j));
    mix(e.level.charCodeAt(0));
    mix(e.latencyMs);
    mix(e.status);
  }
  return `${h.toString(16).padStart(8, "0")}_${res.matchedCount}_${res.totalLatencyMs}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { scanLogLines } = mod;

const filter = { service: "billing", minLatencyMs: 250, levels: ["ERROR", "WARN"] };
const rawLog = generateLogs(WORKLOAD_LINES, 0x20260002);
const probeLog = generateLogs(5000, 0x77112233);

const probeChecksum = hashResult(scanLogLines(probeLog, filter));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = hashResult(scanLogLines(rawLog, filter));
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const res = scanLogLines(rawLog, filter);
  const t1 = process.hrtime.bigint();
  const cs = hashResult(res);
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
