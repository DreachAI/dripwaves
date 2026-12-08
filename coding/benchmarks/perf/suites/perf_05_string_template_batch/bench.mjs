import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_05_string_template_batch";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const WORKLOAD_RENDERS = 100_000;
const EXPECTED_CHECKSUM = "21cb273b_100000_6652162";
const EXPECTED_PROBE_CHECKSUM = "b00c64f8_2000_132535";

const TEMPLATES = [
  "Hi {{user.name}}, your {{role|Engineer}} match at {{company.name}} scored {{score}}.",
  "<a href=\"{{url}}\">{{company.name}}</a> — {{user.name}} ({{location|Remote}})",
  "[{{workspace.slug}}] {{user.name}} updated {{entity.type}} #{{entity.id}}: {{{snippet}}}",
  "Subject: {{user.name}} @ {{company.name}} | Priority {{priority|normal}}",
  "Notice: {{company.name}} has {{openRoles}} roles for {{user.name}} in {{location|US}}.",
  "<div>{{user.name}} &bull; {{{badge|<span>New</span>}}} &bull; {{score}}%</div>",
];

function generateJobs(count, seed) {
  let s = (seed >>> 0) || 1;
  const rand = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
  const names = ["Alice Chen", "Bob <Dev>", "Cara O'Brien", "Devon & Co", "Elena Park", "Frank Liu"];
  const companies = ["Acme Corp", "Northstar & Sons", "Hyperion Labs", "Kestrel Systems", "Vanguard AI"];
  const roles = ["Staff Engineer", "ML Researcher", "Systems Architect", undefined];
  const locs = ["San Francisco", "New York", undefined, "London"];
  const jobs = new Array(count);
  for (let i = 0; i < count; i++) {
    jobs[i] = {
      templateIndex: rand() % TEMPLATES.length,
      context: {
        user: { name: names[rand() % names.length] },
        company: { name: companies[rand() % companies.length] },
        workspace: { slug: `ws-${rand() % 20}` },
        entity: { type: "card", id: i },
        role: roles[rand() % roles.length],
        location: locs[rand() % locs.length],
        score: 50 + (rand() % 51),
        openRoles: 1 + (rand() % 12),
        priority: (rand() & 3) === 0 ? "high" : undefined,
        url: `https://drip.example/c/${i}?ref=a&b=1`,
        snippet: `<b>item-${i & 255}</b>`,
        badge: (rand() & 1) === 0 ? `<i>tier-${rand() % 3}</i>` : undefined,
      },
    };
  }
  return jobs;
}

function hashStrings(arr) {
  let h = 0x811c9dc5;
  let totalLen = 0;
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i];
    totalLen += s.length;
    h = Math.imul(h ^ s.length, 16777619) >>> 0;
    const step = Math.max(1, s.length >> 3);
    for (let j = 0; j < s.length; j += step) {
      h = Math.imul(h ^ s.charCodeAt(j), 16777619) >>> 0;
    }
  }
  return `${h.toString(16).padStart(8, "0")}_${arr.length}_${totalLen}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { renderBatch } = mod;

const jobs = generateJobs(WORKLOAD_RENDERS, 0x5050cafe);
const probeJobs = generateJobs(2000, 0x1234abcd);

const probeChecksum = hashStrings(renderBatch(TEMPLATES, probeJobs));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = hashStrings(renderBatch(TEMPLATES, jobs));
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const out = renderBatch(TEMPLATES, jobs);
  const t1 = process.hrtime.bigint();
  const cs = hashStrings(out);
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
const opsPerSec = WORKLOAD_RENDERS / (p50 / 1000);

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
    workload_ops: WORKLOAD_RENDERS,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
