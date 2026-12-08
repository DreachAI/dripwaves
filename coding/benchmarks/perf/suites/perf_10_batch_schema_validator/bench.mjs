import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_10_batch_schema_validator";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const WORKLOAD_PAYLOADS = 50_000;
const EXPECTED_CHECKSUM = "1c55310e_44894_5106_5106";
const EXPECTED_PROBE_CHECKSUM = "a4b10e41_1815_185_185";

const SCHEMA = {
  type: "object",
  required: ["id", "eventType", "tenantId", "actor", "items"],
  additionalProperties: false,
  properties: {
    id: { type: "string", pattern: "^evt_[0-9]+$", minLength: 5, maxLength: 24 },
    eventType: { type: "string", enum: ["created", "updated", "dispatched", "settled"] },
    tenantId: { type: "string", pattern: "^ws_[0-9]{2}$" },
    priority: { type: "number", integer: true, min: 0, max: 10 },
    retryable: { type: "boolean" },
    actor: {
      type: "object",
      required: ["id", "role"],
      additionalProperties: false,
      properties: {
        id: { type: "string", minLength: 3, maxLength: 32 },
        role: { type: "string", enum: ["admin", "member", "bot"] },
      },
    },
    items: {
      type: "array",
      minItems: 1,
      maxItems: 5,
      items: {
        type: "object",
        required: ["sku", "amount"],
        additionalProperties: false,
        properties: {
          sku: { type: "string", minLength: 2, maxLength: 16 },
          amount: { type: "number", min: 0, max: 100000 },
        },
      },
    },
  },
};

function makeRng(seedInit) {
  let s = (seedInit >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

function generatePayloads(count, seed) {
  const rand = makeRng(seed);
  const eventTypes = ["created", "updated", "dispatched", "settled"];
  const roles = ["admin", "member", "bot"];
  const out = new Array(count);

  for (let i = 0; i < count; i++) {
    const itemCount = 1 + (rand() % 3);
    const items = new Array(itemCount);
    for (let j = 0; j < itemCount; j++) {
      items[j] = { sku: `SK${(rand() % 90) + 10}`, amount: (rand() % 50000) / 100 };
    }
    const obj = {
      id: `evt_${i}`,
      eventType: eventTypes[rand() % eventTypes.length],
      tenantId: `ws_${String(rand() % 50).padStart(2, "0")}`,
      priority: rand() % 11,
      retryable: (rand() & 1) === 0,
      actor: { id: `usr_${rand() % 500}`, role: roles[rand() % roles.length] },
      items,
    };
    // ~10% invalid payloads exercising distinct error paths
    const fault = rand() % 50;
    if (fault === 0) obj.id = "bad_id";
    else if (fault === 1) obj.eventType = "bogus";
    else if (fault === 2) obj.priority = 99;
    else if (fault === 3) obj.actor.role = "guest";
    else if (fault === 4) obj.items[0].amount = -5;
    out[i] = obj;
  }
  return out;
}

function formatChecksum(s) {
  return `${s.errorDigest.toString(16).padStart(8, "0")}_${s.validCount}_${s.invalidCount}_${s.totalErrors}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { validateBatch } = mod;

const payloads = generatePayloads(WORKLOAD_PAYLOADS, 0x1010f010);
const probePayloads = generatePayloads(2000, 0x88442211);

const probeChecksum = formatChecksum(validateBatch(SCHEMA, probePayloads));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = formatChecksum(validateBatch(SCHEMA, payloads));
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const summary = validateBatch(SCHEMA, payloads);
  const t1 = process.hrtime.bigint();
  const cs = formatChecksum(summary);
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
const opsPerSec = WORKLOAD_PAYLOADS / (p50 / 1000);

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
    workload_ops: WORKLOAD_PAYLOADS,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
