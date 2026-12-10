import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { scanLogLines } = mod;

assert.equal(typeof scanLogLines, "function");

// 1. Empty input
assert.deepEqual(
  scanLogLines("", { service: "billing", minLatencyMs: 100, levels: ["ERROR", "WARN"] }),
  {
    totalLines: 0,
    matchedCount: 0,
    errorCount: 0,
    totalLatencyMs: 0,
    maxLatencyMs: 0,
    entries: [],
  }
);

// 2. Mixed CRLF/LF, blank lines, prefix-colliding service names, malformed lines
const sample = [
  "",
  "   ",
  '2026-12-07T00:00:01Z level=ERROR service=billing reqId=req_1 latencyMs=250 status=503 msg="boom"',
  '2026-12-07T00:00:02Z level=WARN service=billing reqId=req_2 latencyMs=100 status=429 msg="slow"',
  '2026-12-07T00:00:03Z level=ERROR service=billing-v2 reqId=req_3 latencyMs=900 status=500 msg="wrong svc prefix"',
  '2026-12-07T00:00:04Z level=INFO service=billing reqId=req_4 latencyMs=500 status=200 msg="wrong level"',
  '2026-12-07T00:00:05Z level=ERROR service=billing reqId=req_5 latencyMs=99 status=500 msg="below min"',
  '2026-12-07T00:00:06Z level=ERROR xservice=billing reqId=req_6 latencyMs=300 status=500 msg="word boundary"',
  '2026-12-07T00:00:07Z level=ERROR service=billing reqId=req_7 latencyMs=400 status=abc msg="bad status"',
  '2026-12-07T00:00:08Z level=ERROR service=billing reqId=req_8 latencyMs=400ms status=500 msg="bad latency"',
  '2026-12-07T00:00:09Z level=ERROR service=auth reqId=req_9 latencyMs=400 status=500 msg="service=billing in msg"',
  "",
].join("\r\n");

const res = scanLogLines(sample, {
  service: "billing",
  minLatencyMs: 100,
  levels: ["ERROR", "WARN"],
});

assert.equal(res.totalLines, 9);
assert.equal(res.matchedCount, 2);
assert.equal(res.errorCount, 1);
assert.equal(res.totalLatencyMs, 350);
assert.equal(res.maxLatencyMs, 250);
assert.deepEqual(res.entries, [
  { reqId: "req_1", level: "ERROR", latencyMs: 250, status: 503 },
  { reqId: "req_2", level: "WARN", latencyMs: 100, status: 429 },
]);

// 3. No trailing newline + DEBUG level match
const single = '2026-12-07T00:00:00Z level=DEBUG service=ingest reqId=r99 latencyMs=0 status=200';
const res2 = scanLogLines(single, { service: "ingest", minLatencyMs: 0, levels: ["DEBUG"] });
assert.equal(res2.totalLines, 1);
assert.equal(res2.matchedCount, 1);
assert.equal(res2.errorCount, 0);
assert.deepEqual(res2.entries, [{ reqId: "r99", level: "DEBUG", latencyMs: 0, status: 200 }]);

console.log(`PASS perf_02_log_line_scanner (${path.basename(target)})`);
