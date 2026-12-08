import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_08_streaming_sse_parser";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const WORKLOAD_EVENTS = 50_000;
const EXPECTED_CHECKSUM = "202b26a8_50000_1468701";
const EXPECTED_PROBE_CHECKSUM = "f1c3a571_2000_56069";

function makeRng(seedInit) {
  let s = (seedInit >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

function generateSseChunks(eventCount, seed) {
  const rand = makeRng(seed);
  const types = ["token", "delta", "tool_call", "status", "message"];
  const parts = new Array(eventCount);
  for (let i = 0; i < eventCount; i++) {
    const t = types[rand() % types.length];
    const hasTwoLines = (rand() & 3) === 0;
    const isComment = (rand() & 7) === 0;
    let block = isComment ? `: ping ${i}\n` : "";
    if (t !== "message") block += `event: ${t}\n`;
    block += `id: ev_${i}\n`;
    if ((rand() & 15) === 0) block += `retry: ${500 + (rand() % 5000)}\n`;
    block += `data: {"seq":${i},"tok":"w_${rand() % 1000}"}\n`;
    if (hasTwoLines) block += `data: {"ext":${rand() % 99}}\n`;
    block += "\n";
    parts[i] = block;
  }
  const full = new TextEncoder().encode(parts.join(""));
  // Split into buffered stream frames (128KB-256KB)
  const chunks = [];
  let offset = 0;
  while (offset < full.length) {
    const sz = 131072 + (rand() % 131072);
    const end = Math.min(full.length, offset + sz);
    chunks.push(full.subarray(offset, end));
    offset = end;
  }
  return chunks;
}

function hashEvents(events) {
  let h = 0x811c9dc5;
  let totalDataLen = 0;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    totalDataLen += e.data.length;
    h = Math.imul(h ^ e.event.charCodeAt(0), 16777619) >>> 0;
    h = Math.imul(h ^ e.data.length, 16777619) >>> 0;
    if (e.data.length > 0) {
      h = Math.imul(h ^ e.data.charCodeAt(e.data.length - 1), 16777619) >>> 0;
    }
    if (e.id !== null) h = Math.imul(h ^ e.id.length, 16777619) >>> 0;
    if (e.retry !== null) h = Math.imul(h ^ e.retry, 16777619) >>> 0;
  }
  return `${h.toString(16).padStart(8, "0")}_${events.length}_${totalDataLen}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { parseSseStream } = mod;

const chunks = generateSseChunks(WORKLOAD_EVENTS, 0x8080e008);
const probeChunks = generateSseChunks(2000, 0x4488cc11);

const probeChecksum = hashEvents(parseSseStream(probeChunks));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = hashEvents(parseSseStream(chunks));
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const out = parseSseStream(chunks);
  const t1 = process.hrtime.bigint();
  const cs = hashEvents(out);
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
const opsPerSec = WORKLOAD_EVENTS / (p50 / 1000);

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
    workload_ops: WORKLOAD_EVENTS,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
