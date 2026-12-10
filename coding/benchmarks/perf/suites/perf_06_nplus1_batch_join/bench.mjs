import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_06_nplus1_batch_join";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const WORKLOAD_APPS = 20_000;
const EXPECTED_CHECKSUM = "adc53a53_17620_2649";
const EXPECTED_PROBE_CHECKSUM = "81598400_1302_194";

function makeRng(seedInit) {
  let s = (seedInit >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

function generateDataset(appCount, seed) {
  const rand = makeRng(seed);
  const wsCount = 40;
  const companyCount = 120;
  const personCount = 240;
  const noteCount = Math.floor(appCount * 0.15);

  const workspaces = Array.from({ length: wsCount }, (_, i) => ({
    id: `ws_${i}`,
    name: `Workspace ${i}`,
    archived: i % 8 === 0,
  }));
  const companies = Array.from({ length: companyCount }, (_, i) => ({
    id: `co_${i}`,
    name: `Company ${i}`,
    domain: `co${i}.example.com`,
  }));
  const people = Array.from({ length: personCount }, (_, i) => ({
    id: `pe_${i}`,
    firstName: `First${i}`,
    lastName: `Last${i}`,
    email: `user${i}@example.com`,
  }));
  const stages = ["sourced", "applied", "screen", "interview", "offer"];
  const applications = Array.from({ length: appCount }, (_, i) => ({
    id: `app_${i}`,
    workspaceId: `ws_${rand() % wsCount}`,
    personId: `pe_${rand() % personCount}`,
    companyId: (rand() % 10) === 0 ? null : `co_${rand() % companyCount}`,
    stage: stages[rand() % stages.length],
  }));
  const notes = Array.from({ length: noteCount }, (_, i) => ({
    id: `note_${i}`,
    applicationId: `app_${rand() % appCount}`,
    createdAt: 1700000000 + (rand() % 1000000),
  }));

  return { applications, workspaces, people, companies, notes, includeArchived: false };
}

function hashRows(rows) {
  let h = 0x811c9dc5;
  let noteSum = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    noteSum += r.noteCount;
    h = Math.imul(h ^ r.id.length, 16777619) >>> 0;
    h = Math.imul(h ^ r.workspaceName.charCodeAt(r.workspaceName.length - 1), 16777619) >>> 0;
    h = Math.imul(h ^ r.personEmail.charCodeAt(4), 16777619) >>> 0;
    h = Math.imul(h ^ (r.companyName ? r.companyName.length : 0), 16777619) >>> 0;
    h = Math.imul(h ^ r.noteCount, 16777619) >>> 0;
    h = Math.imul(h ^ (r.latestNoteAt ?? 0), 16777619) >>> 0;
  }
  return `${h.toString(16).padStart(8, "0")}_${rows.length}_${noteSum}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { hydrateApplications } = mod;

const dataset = generateDataset(WORKLOAD_APPS, 0x6060b006);
const probeDataset = generateDataset(1500, 0x336699cc);

const probeChecksum = hashRows(hydrateApplications(probeDataset));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = hashRows(hydrateApplications(dataset));
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const out = hydrateApplications(dataset);
  const t1 = process.hrtime.bigint();
  const cs = hashRows(out);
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
const opsPerSec = WORKLOAD_APPS / (p50 / 1000);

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
    workload_ops: WORKLOAD_APPS,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
