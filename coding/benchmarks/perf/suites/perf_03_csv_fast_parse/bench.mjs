import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_03_csv_fast_parse";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const WORKLOAD_ROWS = 50_000;
const EXPECTED_CHECKSUM = "f8221750_50001_300006";
const EXPECTED_PROBE_CHECKSUM = "d1983dc7_2001_12006";

function makeRng(seedInit) {
  let s = (seedInit >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

function generateCsv(rowCount, seed) {
  const rand = makeRng(seed);
  const roles = ["Engineer", "Staff, Infra", 'Lead "Systems"', "Product", "Design", "Recruiter"];
  const cities = ["San Francisco, CA", "New York, NY", "Austin", "Seattle", "Boston", "London"];
  const lines = new Array(rowCount + 1);
  lines[0] = "id,name,role,city,salary,active";
  for (let i = 0; i < rowCount; i++) {
    const role = roles[rand() % roles.length];
    const city = cities[rand() % cities.length];
    const salary = 90000 + (rand() % 180000);
    const active = (rand() & 1) === 0 ? "true" : "false";
    const qRole = role.includes(",") || role.includes('"') ? `"${role.replace(/"/g, '""')}"` : role;
    const qCity = city.includes(",") ? `"${city}"` : city;
    lines[i + 1] = `${i},user_${i},${qRole},${qCity},${salary},${active}`;
  }
  return lines.join("\r\n") + "\r\n";
}

function hashRows(rows) {
  let h = 0x811c9dc5;
  let totalFields = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    totalFields += r.length;
    h = Math.imul(h ^ r.length, 16777619) >>> 0;
    for (let j = 0; j < r.length; j++) {
      const f = r[j];
      h = Math.imul(h ^ f.length, 16777619) >>> 0;
      if (f.length > 0) {
        h = Math.imul(h ^ f.charCodeAt(0), 16777619) >>> 0;
        h = Math.imul(h ^ f.charCodeAt(f.length - 1), 16777619) >>> 0;
      }
    }
  }
  return `${h.toString(16).padStart(8, "0")}_${rows.length}_${totalFields}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { parseCsv } = mod;

const csvInput = generateCsv(WORKLOAD_ROWS, 0x3030c503);
const probeInput = generateCsv(2000, 0x114477aa);

const probeChecksum = hashRows(parseCsv(probeInput));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = hashRows(parseCsv(csvInput));
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const rows = parseCsv(csvInput);
  const t1 = process.hrtime.bigint();
  const cs = hashRows(rows);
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
const opsPerSec = WORKLOAD_ROWS / (p50 / 1000);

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
    workload_ops: WORKLOAD_ROWS,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
