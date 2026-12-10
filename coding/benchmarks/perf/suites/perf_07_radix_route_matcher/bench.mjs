import path from "node:path";
import { pathToFileURL } from "node:url";

const TASK_ID = "perf_07_radix_route_matcher";
const WARMUP_ITERS = 3;
const MEASURE_ITERS = 9;
const WORKLOAD_LOOKUPS = 100_000;
const EXPECTED_CHECKSUM = "65c686ea_90258";
const EXPECTED_PROBE_CHECKSUM = "d2ab3e64_3570";

function makeRng(seedInit) {
  let s = (seedInit >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

function generateWorkload(routeCount, lookupCount, seed) {
  const rand = makeRng(seed);
  // Realistic REST API method distribution: 65% GET, 15% POST, 10% PUT, 5% DELETE, 5% PATCH
  const methods = [
    "GET", "GET", "GET", "GET", "GET", "GET", "GET", "GET", "GET", "GET", "GET", "GET", "GET",
    "POST", "POST", "POST", "PUT", "PUT", "DELETE", "PATCH",
  ];
  const namespaces = [
    "workspaces", "people", "companies", "jobs", "applications",
    "campaigns", "messages", "webhooks", "billing", "analytics",
  ];
  const actions = ["list", "summary", "export", "stats", "audit", "settings", "members", "tags"];

  const routes = [];
  // Generate exactly routeCount routes: mix of static, 1-param, 2-param, and wildcards
  for (let i = 0; i < routeCount; i++) {
    const method = methods[i % methods.length];
    const ns = namespaces[Math.floor(i / methods.length) % namespaces.length];
    const bucket = i % 4;
    let pattern;
    if (bucket === 0) {
      pattern = `/api/v1/${ns}/${actions[i % actions.length]}/${Math.floor(i / 40)}`;
    } else if (bucket === 1) {
      pattern = `/api/v1/${ns}/:id/${actions[i % actions.length]}`;
    } else if (bucket === 2) {
      pattern = `/api/v1/${ns}/:workspaceId/items/:itemId/${actions[i % actions.length]}`;
    } else {
      pattern = `/assets/${ns}/${Math.floor(i / 20)}/*filepath`;
    }
    routes.push({ method, pattern, routeId: `r_${i}` });
  }

  const requests = new Array(lookupCount);
  for (let i = 0; i < lookupCount; i++) {
    const pick = rand() % 10;
    if (pick === 9) {
      // 10% 404 misses
      requests[i] = { method: "GET", path: `/api/v1/unknown/${rand() % 500}/missing` };
    } else {
      const r = routes[rand() % routes.length];
      let p = r.pattern
        .replace(":workspaceId", `ws_${rand() % 100}`)
        .replace(":itemId", `it_${rand() % 1000}`)
        .replace(":id", `id_${rand() % 1000}`)
        .replace("*filepath", `dir${rand() % 10}/file_${rand() % 500}.json`);
      if ((rand() & 3) === 0) p += `?page=${rand() % 20}`;
      requests[i] = { method: r.method, path: p };
    }
  }

  return { routes, requests };
}

function hashMatches(matches) {
  let h = 0x811c9dc5;
  let hits = 0;
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    if (m === null) {
      h = Math.imul(h ^ 0x55, 16777619) >>> 0;
      continue;
    }
    hits++;
    for (let j = 0; j < m.routeId.length; j++) {
      h = Math.imul(h ^ m.routeId.charCodeAt(j), 16777619) >>> 0;
    }
    const keys = Object.keys(m.params);
    for (let j = 0; j < keys.length; j++) {
      const val = m.params[keys[j]];
      h = Math.imul(h ^ val.length, 16777619) >>> 0;
      if (val.length > 0) {
        h = Math.imul(h ^ val.charCodeAt(val.length - 1), 16777619) >>> 0;
      }
    }
  }
  return `${h.toString(16).padStart(8, "0")}_${hits}`;
}

const targetArg = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(targetArg)).href);
const { matchRoutesBatch } = mod;

const { routes, requests } = generateWorkload(200, WORKLOAD_LOOKUPS, 0x7070c007);
const probe = generateWorkload(60, 4000, 0x9911aa22);

const probeChecksum = hashMatches(matchRoutesBatch(probe.routes, probe.requests));
if (EXPECTED_PROBE_CHECKSUM !== "PENDING" && probeChecksum !== EXPECTED_PROBE_CHECKSUM) {
  console.error(`Probe checksum mismatch: got ${probeChecksum}, expected ${EXPECTED_PROBE_CHECKSUM}`);
  process.exit(1);
}

let lastChecksum = "";
for (let i = 0; i < WARMUP_ITERS; i++) {
  lastChecksum = hashMatches(matchRoutesBatch(routes, requests));
  if (EXPECTED_CHECKSUM !== "PENDING" && lastChecksum !== EXPECTED_CHECKSUM) {
    console.error(`Checksum mismatch during warmup: got ${lastChecksum}, expected ${EXPECTED_CHECKSUM}`);
    process.exit(1);
  }
}

const timesMs = [];
for (let i = 0; i < MEASURE_ITERS; i++) {
  const t0 = process.hrtime.bigint();
  const out = matchRoutesBatch(routes, requests);
  const t1 = process.hrtime.bigint();
  const cs = hashMatches(out);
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
const opsPerSec = WORKLOAD_LOOKUPS / (p50 / 1000);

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
    workload_ops: WORKLOAD_LOOKUPS,
    checksum: lastChecksum,
    ...(EXPECTED_CHECKSUM === "PENDING" ? { probe_checksum: probeChecksum } : {}),
  })
);
