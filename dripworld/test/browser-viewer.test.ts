import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { WatchEvent } from "../browser/contract.ts";
import { DEFAULT_PORT, parseArgs, startViewer } from "../viewer/server.ts";

const VIEWER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "viewer");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

function send(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<RawResponse> {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolveReq({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on("error", rejectReq);
      },
    );
    req.on("error", rejectReq);
    req.end();
  });
}

function rawTcp(port: number, payload: string): Promise<string> {
  return new Promise((resolveSock, rejectSock) => {
    const socket = createConnection({ host: "127.0.0.1", port }, () => socket.write(payload));
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("end", () => resolveSock(Buffer.concat(chunks).toString("latin1")));
    socket.on("error", rejectSock);
  });
}

function makeEvent(seq: number, over: Partial<WatchEvent> = {}): WatchEvent {
  return {
    seq, ms: seq * 10, kind: "frame", frame: 1, step: seq,
    x: 100, y: 200, down: false, tab: 0, tabs: 2,
    ...over,
  };
}

function assertSecurityHeaders(headers: IncomingHttpHeaders): void {
  assert.equal(headers["cache-control"], "no-store");
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["x-frame-options"], "DENY");
  assert.equal(headers["cross-origin-resource-policy"], "same-origin");
  assert.equal(headers["referrer-policy"], "no-referrer");
  const csp = String(headers["content-security-policy"] ?? "");
  for (const directive of [
    "default-src 'none'", "script-src 'self'", "style-src 'self'",
    "img-src 'self'", "connect-src 'self'", "frame-ancestors 'none'",
  ]) assert.ok(csp.includes(directive), directive);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  for (const name of Object.keys(headers)) {
    assert.ok(!name.startsWith("access-control-"), `unexpected CORS header: ${name}`);
  }
}

test("serves bundled viewer assets, frames, allowlisted score and strict security headers", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "dw-viewer-"));
  const watchDir = join(base, "watch");
  mkdirSync(watchDir);
  t.after(() => rmSync(base, { recursive: true, force: true }));

  writeFileSync(join(watchDir, "1.jpg"), JPEG);
  writeFileSync(join(watchDir, "score.json"), JSON.stringify({
    total: 84.5, stages: { sourced: { points: 10 } }, penalties: [{ kind: "secret" }],
  }));

  const viewer = await startViewer(watchDir, { port: 0 });
  t.after(() => viewer.close());
  assert.equal(viewer.url, `http://127.0.0.1:${viewer.port}/`);

  for (const [route, file, type] of [
    ["/", "index.html", "text/html; charset=utf-8"],
    ["/app.js", "app.js", "text/javascript; charset=utf-8"],
    ["/style.css", "style.css", "text/css; charset=utf-8"],
  ] as const) {
    const res = await send(viewer.port, route);
    assert.equal(res.status, 200, route);
    assert.equal(res.headers["content-type"], type, route);
    assertSecurityHeaders(res.headers);
    assert.deepEqual(res.body, readFileSync(join(VIEWER_DIR, file)));
  }

  const frame = await send(viewer.port, "/frames/1.jpg", {
    headers: { host: `localhost:${viewer.port}`, origin: `http://localhost:${viewer.port}` },
  });
  assert.equal(frame.status, 200);
  assert.equal(frame.headers["content-type"], "image/jpeg");
  assertSecurityHeaders(frame.headers);
  assert.deepEqual(frame.body, JPEG);

  const score = await send(viewer.port, "/score.json");
  assert.equal(score.status, 200);
  assert.equal(score.headers["content-type"], "application/json; charset=utf-8");
  assertSecurityHeaders(score.headers);
  assert.deepEqual(JSON.parse(score.body.toString("utf8")), { total: 84.5 });
});

test("tails events incrementally, ignores partial writes and handles live startup and replacement", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "dw-viewer-tail-"));
  const watchDir = join(base, "watch");
  t.after(() => rmSync(base, { recursive: true, force: true }));

  // Starts cleanly before watchDir exists.
  const viewer = await startViewer(watchDir, { port: 0 });
  t.after(() => viewer.close());

  const beforeDir = await send(viewer.port, "/events?after=0");
  assert.equal(beforeDir.status, 200);
  assert.deepEqual(JSON.parse(beforeDir.body.toString("utf8")), []);
  assert.equal((await send(viewer.port, "/events")).status, 200);
  assert.equal((await send(viewer.port, "/frames/1.jpg")).status, 404);
  assert.equal((await send(viewer.port, "/score.json")).status, 404);

  mkdirSync(watchDir);
  const eventsFile = join(watchDir, "events.jsonl");

  // Partial first line split mid-UTF-8 em-dash (E2 80 94), without trailing newline.
  const e1 = makeEvent(1, {
    kind: "start",
    options: { seat: "human", driver: "manual", goal: "Hire — fast", steps: 10, seconds: 60 },
  });
  const e1Bytes = Buffer.from(`${JSON.stringify(e1)}\n`, "utf8");
  const splitAt = e1Bytes.indexOf(0xe2) + 1;
  assert.ok(splitAt > 0);
  writeFileSync(eventsFile, e1Bytes.subarray(0, splitAt));

  assert.deepEqual(JSON.parse((await send(viewer.port, "/events?after=0")).body.toString("utf8")), []);

  // Complete line 1, append full line 2 and partial line 3 (no newline).
  const e2 = makeEvent(2, { kind: "input", op: "click", down: true });
  const e3 = makeEvent(3, { kind: "input", op: "click", down: false });
  const e3Line = `${JSON.stringify(e3)}\r\n`;
  appendFileSync(eventsFile, Buffer.concat([
    e1Bytes.subarray(splitAt),
    Buffer.from(`${JSON.stringify(e2)}\n${e3Line.slice(0, 18)}`, "utf8"),
  ]));

  const firstBatch = JSON.parse((await send(viewer.port, "/events?after=0")).body.toString("utf8")) as WatchEvent[];
  assert.deepEqual(firstBatch, [e1, e2]);
  assert.deepEqual(JSON.parse((await send(viewer.port, "/events?after=1")).body.toString("utf8")), [e2]);
  assert.deepEqual(JSON.parse((await send(viewer.port, "/events?after=2")).body.toString("utf8")), []);

  // Complete line 3 (CRLF), include malformed line, append line 4.
  const e4 = makeEvent(4, { kind: "end", status: "done" });
  appendFileSync(eventsFile, `${e3Line.slice(18)}{not-json\n${JSON.stringify(e4)}\n`);
  assert.deepEqual(JSON.parse((await send(viewer.port, "/events?after=2")).body.toString("utf8")), [e3, e4]);

  // Concurrent reads must not duplicate appended lines.
  const e5 = makeEvent(5, { kind: "frame", frame: 2 });
  appendFileSync(eventsFile, `${JSON.stringify(e5)}\n`);
  const [a, b] = await Promise.all([send(viewer.port, "/events?after=4"), send(viewer.port, "/events?after=4")]);
  assert.deepEqual(JSON.parse(a.body.toString("utf8")), [e5]);
  assert.deepEqual(JSON.parse(b.body.toString("utf8")), [e5]);

  // Truncation/replacement resets the incremental cache cleanly.
  const fresh = makeEvent(1, { kind: "start", ms: 0 });
  writeFileSync(eventsFile, `${JSON.stringify(fresh)}\n`);
  assert.deepEqual(JSON.parse((await send(viewer.port, "/events?after=0")).body.toString("utf8")), [fresh]);

  // Partial or invalid score.json returns 404 until valid JSON with finite numeric total is present.
  writeFileSync(join(watchDir, "score.json"), '{"total":');
  assert.equal((await send(viewer.port, "/score.json")).status, 404);
  writeFileSync(join(watchDir, "score.json"), JSON.stringify({ total: "bad" }));
  assert.equal((await send(viewer.port, "/score.json")).status, 404);
  writeFileSync(join(watchDir, "score.json"), JSON.stringify({ total: 0 }));
  assert.deepEqual(JSON.parse((await send(viewer.port, "/score.json")).body.toString("utf8")), { total: 0 });
});

test("enforces GET only and rejects spoofed Host and cross-origin Origin headers", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "dw-viewer-http-"));
  const watchDir = join(base, "watch");
  mkdirSync(watchDir);
  t.after(() => rmSync(base, { recursive: true, force: true }));
  writeFileSync(join(watchDir, "1.jpg"), JPEG);
  writeFileSync(join(watchDir, "score.json"), '{"total":1}');

  const viewer = await startViewer(watchDir, { port: 0 });
  t.after(() => viewer.close());

  for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"]) {
    for (const route of ["/", "/events?after=0", "/frames/1.jpg", "/score.json"]) {
      const res = await send(viewer.port, route, { method });
      assert.equal(res.status, 405, `${method} ${route}`);
      assert.equal(res.headers["allow"], "GET", `${method} ${route}`);
      assert.equal(res.body.length, 0, `${method} ${route}`);
      assertSecurityHeaders(res.headers);
    }
  }

  for (const host of [
    "evil.example",
    `evil.example:${viewer.port}`,
    `127.0.0.1:${viewer.port + 1}`,
    "127.0.0.1",
    `0.0.0.0:${viewer.port}`,
    `[::1]:${viewer.port}`,
    `127.0.0.1:${viewer.port}.evil.example`,
  ]) {
    const res = await send(viewer.port, "/", { headers: { host } });
    assert.equal(res.status, 403, host);
    assertSecurityHeaders(res.headers);
  }

  // Raw HTTP/1.0 without Host header is denied.
  const noHost = await rawTcp(viewer.port, "GET / HTTP/1.0\r\n\r\n");
  assert.match(noHost, /^HTTP\/1\.[01] 403 /);

  for (const origin of [
    "https://evil.example",
    "null",
    `https://127.0.0.1:${viewer.port}`,
    `http://localhost:${viewer.port}`,
  ]) {
    const res = await send(viewer.port, "/events?after=0", {
      headers: { host: `127.0.0.1:${viewer.port}`, origin },
    });
    assert.equal(res.status, 403, origin);
  }
});

test("denies traversal, percent-encoding, backslashes, sibling run files and invalid queries", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "dw-viewer-path-"));
  const watchDir = join(base, "watch");
  const exchangeDir = join(base, "exchange");
  mkdirSync(watchDir);
  mkdirSync(exchangeDir);
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const secret = "CANARY_PRIVATE_RUN_SECRET";
  writeFileSync(join(base, "keys.json"), secret);
  writeFileSync(join(base, "config.json"), secret);
  writeFileSync(join(base, "truth.jsonl"), secret);
  writeFileSync(join(base, "score.json"), JSON.stringify({ total: 99, secret }));
  writeFileSync(join(exchangeDir, "request.json"), secret);
  writeFileSync(join(watchDir, "1.jpg"), JPEG);
  writeFileSync(join(watchDir, "frame.tmp"), secret);
  writeFileSync(join(watchDir, "events.jsonl"), `${JSON.stringify(makeEvent(1))}\n`);

  const viewer = await startViewer(watchDir, { port: 0 });
  t.after(() => viewer.close());

  for (const badPath of [
    "/../keys.json",
    "/../config.json",
    "/../truth.jsonl",
    "/../score.json",
    "/../exchange/request.json",
    "/frames/../events.jsonl",
    "/frames/../score.json",
    "/frames/../../keys.json",
    "/%2e%2e/keys.json",
    "/%2e%2e%2fkeys.json",
    "/frames/%2e%2e/score.json",
    "/frames/%31.jpg",
    "/frames/1%2ejpg",
    "/%2fapp.js",
    "/app%2ejs",
    "//app.js",
    "/./app.js",
    "/app.js/",
    "/index.html",
    "/server.ts",
    "/events.jsonl",
    "/frame.tmp",
    "/frames/",
    "/frames/0.jpg",
    "/frames/-1.jpg",
    "/frames/01.jpg",
    "/frames/1.JPG",
    "/frames/1.jpg.txt",
    "/frames/999999999999999999999999.jpg",
  ]) {
    const res = await send(viewer.port, badPath);
    assert.equal(res.status, 404, badPath);
    assert.ok(!res.body.toString("utf8").includes(secret), badPath);
  }

  for (const rawPath of ["/..\\keys.json", "/frames/1.jpg\\..\\keys.json", `http://127.0.0.1:${viewer.port}/`]) {
    const raw = await rawTcp(
      viewer.port,
      `GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1:${viewer.port}\r\nConnection: close\r\n\r\n`,
    );
    assert.match(raw, /^HTTP\/1\.1 (400|404) /, rawPath);
    assert.ok(!raw.includes(secret), rawPath);
  }

  for (const badQuery of [
    "/events?after=-1",
    "/events?after=abc",
    "/events?after=1.5",
    "/events?after=01",
    "/events?after=",
    "/events?after=1&after=2",
    "/events?foo=bar",
    "/events?after=999999999999999999999999",
    "/?x=1",
    "/app.js?v=1",
    "/style.css?v=1",
    "/frames/1.jpg?x=1",
    "/score.json?x=1",
  ]) {
    const res = await send(viewer.port, badQuery);
    assert.equal(res.status, 400, badQuery);
  }
});

test("rejects symlinks (including watch root, runtime swap and assets) and non-regular files", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "dw-viewer-sym-"));
  const secretDir = join(base, "secret");
  const watchDir = join(base, "watch");
  const assetsDir = join(base, "assets");
  mkdirSync(secretDir);
  mkdirSync(watchDir);
  mkdirSync(assetsDir);
  t.after(() => rmSync(base, { recursive: true, force: true }));

  writeFileSync(join(secretDir, "events.jsonl"), `${JSON.stringify(makeEvent(1))}\n`);
  writeFileSync(join(secretDir, "1.jpg"), JPEG);
  writeFileSync(join(secretDir, "score.json"), '{"total":55}');
  writeFileSync(join(secretDir, "evil.js"), "console.log('leak');");
  for (const file of ["index.html", "style.css"]) copyFileSync(join(VIEWER_DIR, file), join(assetsDir, file));
  symlinkSync(join(secretDir, "evil.js"), join(assetsDir, "app.js"));

  // Symlink or non-directory watchDir / assetsDir rejected at startup (even with trailing slash).
  const watchLink = join(base, "watch-link");
  const assetsLink = join(base, "assets-link");
  const regularFile = join(base, "not-a-dir");
  symlinkSync(secretDir, watchLink);
  symlinkSync(VIEWER_DIR, assetsLink);
  writeFileSync(regularFile, "x");
  await assert.rejects(startViewer(watchLink, { port: 0 }), /not a real directory/);
  await assert.rejects(startViewer(`${watchLink}/`, { port: 0 }), /not a real directory/);
  await assert.rejects(startViewer(regularFile, { port: 0 }), /not a real directory/);
  await assert.rejects(startViewer(watchDir, { port: 0, assetsDir: assetsLink }), /not a real directory/);

  // Symlink files inside watchDir (external + intra-dir) and directory disguised as frame.
  writeFileSync(join(watchDir, "1.jpg"), JPEG);
  symlinkSync(join(secretDir, "events.jsonl"), join(watchDir, "events.jsonl"));
  symlinkSync(join(secretDir, "1.jpg"), join(watchDir, "2.jpg"));
  symlinkSync(join(watchDir, "1.jpg"), join(watchDir, "4.jpg"));
  symlinkSync(join(secretDir, "score.json"), join(watchDir, "score.json"));
  mkdirSync(join(watchDir, "3.jpg"));

  const viewer = await startViewer(watchDir, { port: 0, assetsDir });
  t.after(() => viewer.close());

  assert.equal((await send(viewer.port, "/events?after=0")).status, 403);
  assert.equal((await send(viewer.port, "/frames/2.jpg")).status, 403);
  assert.equal((await send(viewer.port, "/frames/4.jpg")).status, 403);
  assert.equal((await send(viewer.port, "/frames/3.jpg")).status, 403);
  assert.equal((await send(viewer.port, "/score.json")).status, 403);
  assert.equal((await send(viewer.port, "/app.js")).status, 403);
  assert.equal((await send(viewer.port, "/frames/1.jpg")).status, 200);

  // Runtime symlink swap of watchDir is immediately denied.
  rmSync(watchDir, { recursive: true, force: true });
  symlinkSync(secretDir, watchDir);
  assert.equal((await send(viewer.port, "/events?after=0")).status, 403);
  assert.equal((await send(viewer.port, "/frames/1.jpg")).status, 403);
  assert.equal((await send(viewer.port, "/score.json")).status, 403);

  // Missing watchDir later created as a symlink is also denied.
  const lateWatch = join(base, "late-watch");
  const late = await startViewer(lateWatch, { port: 0 });
  t.after(() => late.close());
  assert.equal((await send(late.port, "/events?after=0")).status, 200);
  symlinkSync(secretDir, lateWatch);
  assert.equal((await send(late.port, "/events?after=0")).status, 403);
  assert.equal((await send(late.port, "/frames/1.jpg")).status, 403);
  assert.equal((await send(late.port, "/score.json")).status, 403);
});

test("rejects multi-link hard-linked watch files and viewer assets", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "dw-viewer-link-"));
  const secretDir = join(base, "secret");
  const watchDir = join(base, "watch");
  const assetsDir = join(base, "assets");
  mkdirSync(secretDir);
  mkdirSync(watchDir);
  mkdirSync(assetsDir);
  t.after(() => rmSync(base, { recursive: true, force: true }));

  writeFileSync(join(secretDir, "events.jsonl"), `${JSON.stringify(makeEvent(1))}\n`);
  writeFileSync(join(secretDir, "1.jpg"), JPEG);
  writeFileSync(join(secretDir, "score.json"), '{"total":55}');
  writeFileSync(join(secretDir, "evil.css"), "body{background:red}");
  copyFileSync(join(VIEWER_DIR, "index.html"), join(assetsDir, "index.html"));
  copyFileSync(join(VIEWER_DIR, "app.js"), join(assetsDir, "app.js"));

  linkSync(join(secretDir, "events.jsonl"), join(watchDir, "events.jsonl"));
  linkSync(join(secretDir, "1.jpg"), join(watchDir, "1.jpg"));
  linkSync(join(secretDir, "score.json"), join(watchDir, "score.json"));
  linkSync(join(secretDir, "evil.css"), join(assetsDir, "style.css"));
  writeFileSync(join(watchDir, "2.jpg"), JPEG);
  linkSync(join(watchDir, "2.jpg"), join(watchDir, "3.jpg"));

  const viewer = await startViewer(watchDir, { port: 0, assetsDir });
  t.after(() => viewer.close());

  for (const route of ["/events?after=0", "/frames/1.jpg", "/frames/2.jpg", "/frames/3.jpg", "/score.json", "/style.css"]) {
    assert.equal((await send(viewer.port, route)).status, 403, route);
  }
  assert.equal((await send(viewer.port, "/")).status, 200);
});

test("projects only safe WatchEvent fields and rejects malformed entries fail closed", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "dw-viewer-event-"));
  const watchDir = join(base, "watch");
  mkdirSync(watchDir);
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const clean1 = makeEvent(1, {
    kind: "start",
    stats: { posted: 2, touches: 3, agreed: 1, total: 72.5 },
    options: { seat: "worker", driver: "vision", goal: "Place candidate", steps: 20, seconds: 300 },
  });
  const dirty1 = {
    ...clean1,
    secret: "CANARY_TOP",
    url: "https://internal.test/CANARY_URL",
    text: "CANARY_TYPED",
    stats: { ...clean1.stats, evidence: "CANARY_STATS" },
    options: { ...clean1.options, extra: "CANARY_OPTS" },
  };
  const malformed = [
    { seq: 2, kind: "frame" },
    { ...makeEvent(3), x: "100" },
    { ...makeEvent(4), down: "false" },
    { ...makeEvent(5), ms: -1 },
    { ...makeEvent(6), kind: "debug" },
    { ...makeEvent(7), op: "goto" },
    { ...makeEvent(8), dx: 1.5 },
    { ...makeEvent(9), stats: null },
    { ...makeEvent(10), stats: { posted: "1", touches: 0, agreed: 0 } },
    { ...makeEvent(11), stats: { posted: 1, touches: 0, agreed: 0, total: "bad" } },
    { ...makeEvent(12), options: null },
    { ...makeEvent(13), options: { seat: "admin", driver: "manual", goal: "g", steps: 1, seconds: 1 } },
    { ...makeEvent(14), options: { seat: "human", driver: "remote", goal: "g", steps: 1, seconds: 1 } },
    { ...makeEvent(15), options: { seat: "human", driver: "manual", goal: "g", steps: 0, seconds: 1 } },
  ];
  const clean2 = makeEvent(16, { kind: "input", op: "wheel", dx: -10, dy: 240, count: 1 });

  writeFileSync(
    join(watchDir, "events.jsonl"),
    [dirty1, ...malformed, clean2].map((entry) => JSON.stringify(entry)).join("\n") + "\n",
  );

  const viewer = await startViewer(watchDir, { port: 0 });
  t.after(() => viewer.close());

  const res = await send(viewer.port, "/events?after=0");
  assert.equal(res.status, 200);
  const rawBody = res.body.toString("utf8");
  assert.ok(!rawBody.includes("CANARY_"));
  assert.deepEqual(JSON.parse(rawBody), [clean1, clean2]);
});

test("CLI argument parsing defaults to 127.0.0.1:4178 and optional watch directory", async () => {
  assert.equal(DEFAULT_PORT, 4178);
  assert.deepEqual(parseArgs([]), {
    watchDir: resolve(VIEWER_DIR, "..", "run", "watch"),
    port: 4178,
  });
  assert.deepEqual(parseArgs(["./custom/watch"]), {
    watchDir: resolve("./custom/watch"),
    port: 4178,
  });
  assert.deepEqual(parseArgs(["./custom/watch", "--port", "4199"]), {
    watchDir: resolve("./custom/watch"),
    port: 4199,
  });
  assert.deepEqual(parseArgs(["--port", "0", "/tmp/watch-dir"]), {
    watchDir: resolve("/tmp/watch-dir"),
    port: 0,
  });

  for (const bad of [
    ["--host", "0.0.0.0"],
    ["--unknown"],
    ["--port"],
    ["--port", "-1"],
    ["--port", "01"],
    ["--port", "65536"],
    ["--port", "abc"],
    ["--port", "4178", "--port", "4179"],
    ["one", "two"],
  ]) {
    assert.throws(() => parseArgs(bad), /unknown option|invalid port|duplicate option|expected at most one/, bad.join(" "));
  }
  await assert.rejects(startViewer("/tmp/unused-watch", { port: -1 }), /invalid port/);
  await assert.rejects(startViewer("/tmp/unused-watch", { port: 65536 }), /invalid port/);
});
