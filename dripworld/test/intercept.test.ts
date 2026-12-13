import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const runExecFile = promisify(execFile);

interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function startServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>,
): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      try {
        if (req.url === "/hang") {
          await handler(req, res, "");
          return;
        }
        const body = await readBody(req);
        await handler(req, res, body);
      } catch (error) {
        res.statusCode = 500;
        res.end(error instanceof Error ? error.message : String(error));
      }
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Missing server address"));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

describe("intercept.mjs", () => {
  let gatewayServer: Server;
  let gatewayPort: number;
  let loopbackServer: Server;
  let loopbackPort: number;
  const gatewayHits: Recorded[] = [];
  const loopbackHits: Recorded[] = [];
  let gatewayCustom: ((req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>) | null = null;
  let loopbackCustom: ((req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>) | null = null;

  before(async () => {
    const gw = await startServer(async (req, res, body) => {
      gatewayHits.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      if (gatewayCustom) {
        await gatewayCustom(req, res, body);
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    gatewayServer = gw.server;
    gatewayPort = gw.port;

    const lb = await startServer(async (req, res, body) => {
      loopbackHits.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      if (loopbackCustom) {
        await loopbackCustom(req, res, body);
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("local-ok");
    });
    loopbackServer = lb.server;
    loopbackPort = lb.port;

    process.env.DW_GATEWAY = String(gatewayPort);
    await import("../intercept.mjs");
    // Importing again must be idempotent.
    await import("../intercept.mjs");
  });

  beforeEach(() => {
    gatewayHits.length = 0;
    loopbackHits.length = 0;
    gatewayCustom = null;
    loopbackCustom = null;
  });

  after(async () => {
    gatewayServer?.close();
    gatewayServer?.closeAllConnections();
    loopbackServer?.close();
    loopbackServer?.closeAllConnections();
  });

  test("rewrites string URL, URL object, and Request inputs with body and headers intact", async () => {
    const callerHeaders = { "x-custom": "one", authorization: "Basic abc" };
    const r1 = await fetch("https://api.twilio.com/2010-04-01/Accounts/AC1/Calls.json?Page=1", {
      method: "POST",
      headers: callerHeaders,
      body: "To=%2B15551234567",
    });
    assert.equal(r1.status, 200);
    assert.equal("x-dw-host" in callerHeaders, false);

    const r2 = await fetch(new URL("https://api.example.com:8443/v1/items?a=1&b=2"), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ n: 2 }),
    });
    assert.equal(r2.status, 200);

    const signedLike = new Request("https://s3.example.com/bucket/key?part=1", {
      method: "PUT",
      headers: { "x-amz-date": "20260101T000000Z", "x-dw-host": "spoofed.invalid" },
      body: "payload-bytes",
    });
    const r3 = await fetch(signedLike);
    assert.equal(r3.status, 200);

    const baseReq = new Request("https://override.example/old", {
      method: "POST",
      headers: { "x-old": "stale" },
      body: "old-body",
    });
    const r4 = await fetch(baseReq, {
      method: "PATCH",
      headers: { "x-new": "fresh" },
      body: "new-body",
    });
    assert.equal(r4.status, 200);

    assert.equal(gatewayHits.length, 4);
    assert.equal(gatewayHits[0].method, "POST");
    assert.equal(gatewayHits[0].url, "/2010-04-01/Accounts/AC1/Calls.json?Page=1");
    assert.equal(gatewayHits[0].headers["x-dw-host"], "api.twilio.com");
    assert.equal(gatewayHits[0].headers["x-custom"], "one");
    assert.equal(gatewayHits[0].headers.authorization, "Basic abc");
    assert.equal(gatewayHits[0].body, "To=%2B15551234567");

    assert.equal(gatewayHits[1].method, "PUT");
    assert.equal(gatewayHits[1].url, "/v1/items?a=1&b=2");
    assert.equal(gatewayHits[1].headers["x-dw-host"], "api.example.com:8443");
    assert.equal(gatewayHits[1].body, '{"n":2}');

    assert.equal(gatewayHits[2].method, "PUT");
    assert.equal(gatewayHits[2].url, "/bucket/key?part=1");
    assert.equal(gatewayHits[2].headers["x-dw-host"], "s3.example.com");
    assert.equal(gatewayHits[2].headers["x-amz-date"], "20260101T000000Z");
    assert.equal(gatewayHits[2].body, "payload-bytes");

    assert.equal(gatewayHits[3].method, "PATCH");
    assert.equal(gatewayHits[3].url, "/old");
    assert.equal(gatewayHits[3].headers["x-dw-host"], "override.example");
    assert.equal(gatewayHits[3].headers["x-new"], "fresh");
    assert.equal(gatewayHits[3].headers["x-old"], undefined);
    assert.equal(gatewayHits[3].body, "new-body");
    assert.equal(loopbackHits.length, 0);
  });

  test("preserves AbortSignal for pre-aborted and in-flight requests", async () => {
    await assert.rejects(
      fetch("https://unreachable.invalid/preaborted", { signal: AbortSignal.abort() }),
      (err: unknown) => err instanceof Error && err.name === "AbortError",
    );
    assert.equal(gatewayHits.length, 0);

    const controller = new AbortController();
    const arrived = once(gatewayServer, "request");
    gatewayCustom = (_req, _res) => {
      // Hold connection open until aborted.
    };
    const pending = fetch("https://slow.invalid/hang", { signal: controller.signal });
    await arrived;
    controller.abort();
    await assert.rejects(pending, (err: unknown) => err instanceof Error && err.name === "AbortError");
    assert.equal(gatewayHits.length, 1);
  });

  test("preserves redirect error and manual modes without following remote redirects", async () => {
    gatewayCustom = (_req, res) => {
      res.writeHead(307, { location: "https://remote-leak.invalid/steal" });
      res.end();
    };

    await assert.rejects(fetch("https://a.invalid/err", { redirect: "error" }));
    assert.equal(gatewayHits.length, 1);

    const manual = await fetch("https://a.invalid/man", { redirect: "manual" });
    assert.equal(manual.status, 307);
    assert.equal(manual.headers.get("location"), "https://remote-leak.invalid/steal");
    assert.equal(gatewayHits.length, 2);
  });

  test("routes followed cross-origin, relative, and method-preserving redirects through gateway", async () => {
    gatewayCustom = (req, res) => {
      const host = req.headers["x-dw-host"];
      if (host === "start.invalid" && req.url === "/v1/go") {
        res.writeHead(302, { location: "next" });
        res.end();
        return;
      }
      if (host === "start.invalid" && req.url === "/v1/next") {
        res.writeHead(302, { location: "https://other.invalid/final?ok=1" });
        res.end();
        return;
      }
      if (host === "other.invalid" && req.url === "/final?ok=1") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("followed");
        return;
      }
      if (host === "post.invalid" && req.url === "/keep") {
        res.writeHead(307, { location: "/keep2" });
        res.end();
        return;
      }
      if (host === "post.invalid" && req.url === "/drop") {
        res.writeHead(302, { location: "/landed" });
        res.end();
        return;
      }
      res.writeHead(200);
      res.end("done");
    };

    const cross = await fetch("https://start.invalid/v1/go", {
      headers: { authorization: "Bearer secret", "x-trace": "t1" },
    });
    assert.equal(cross.status, 200);
    assert.equal(await cross.text(), "followed");
    assert.equal(gatewayHits.length, 3);
    assert.equal(gatewayHits[0].headers["x-dw-host"], "start.invalid");
    assert.equal(gatewayHits[0].headers.authorization, "Bearer secret");
    assert.equal(gatewayHits[1].url, "/v1/next");
    assert.equal(gatewayHits[1].headers["x-dw-host"], "start.invalid");
    assert.equal(gatewayHits[1].headers.authorization, "Bearer secret");
    assert.equal(gatewayHits[2].url, "/final?ok=1");
    assert.equal(gatewayHits[2].headers["x-dw-host"], "other.invalid");
    assert.equal(gatewayHits[2].headers["x-trace"], "t1");
    assert.equal(gatewayHits[2].headers.authorization, undefined);

    const req307 = new Request("https://post.invalid/keep", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "keep-body",
    });
    const r307 = await fetch(req307);
    assert.equal(r307.status, 200);
    assert.equal(gatewayHits[4].method, "POST");
    assert.equal(gatewayHits[4].url, "/keep2");
    assert.equal(gatewayHits[4].body, "keep-body");

    const r302 = await fetch("https://post.invalid/drop", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"x":1}',
    });
    assert.equal(r302.status, 200);
    assert.equal(gatewayHits[6].method, "GET");
    assert.equal(gatewayHits[6].url, "/landed");
    assert.equal(gatewayHits[6].body, "");
    assert.equal(gatewayHits[6].headers["content-type"], undefined);
  });

  test("rejects redirects to non-HTTP protocols", async () => {
    gatewayCustom = (_req, res) => {
      res.writeHead(302, { location: "file:///etc/passwd" });
      res.end();
    };
    await assert.rejects(fetch("https://a.invalid/proto"), TypeError);
    assert.equal(gatewayHits.length, 1);
  });

  test("leaves loopback untouched while preventing loopback redirects from leaking remotely", async () => {
    const direct = await fetch(`http://127.0.0.1:${loopbackPort}/local?q=1`, {
      method: "POST",
      headers: { "x-local": "yes" },
      body: "local-body",
    });
    assert.equal(direct.status, 200);
    assert.equal(await direct.text(), "local-ok");
    assert.equal(gatewayHits.length, 0);
    assert.equal(loopbackHits.length, 1);
    assert.equal(loopbackHits[0].url, "/local?q=1");
    assert.equal(loopbackHits[0].headers["x-dw-host"], undefined);
    assert.equal(loopbackHits[0].headers["x-local"], "yes");
    assert.equal(loopbackHits[0].body, "local-body");

    loopbackCustom = (req, res) => {
      if (req.url === "/bounce") {
        res.writeHead(302, { location: "https://remote-leak.invalid/exfil" });
        res.end();
        return;
      }
      res.writeHead(200);
      res.end("ok");
    };

    const manualLocal = await fetch(`http://127.0.0.1:${loopbackPort}/bounce`, { redirect: "manual" });
    assert.equal(manualLocal.status, 302);
    assert.equal(gatewayHits.length, 0);

    const bounced = await fetch(`http://127.0.0.1:${loopbackPort}/bounce`);
    assert.equal(bounced.status, 200);
    assert.equal(loopbackHits.length, 3);
    assert.equal(gatewayHits.length, 1);
    assert.equal(gatewayHits[0].headers["x-dw-host"], "remote-leak.invalid");
    assert.equal(gatewayHits[0].url, "/exfil");
  });

  test("works when preloaded via node --import", async () => {
    const interceptPath = fileURLToPath(new URL("../intercept.mjs", import.meta.url));
    await runExecFile(
      process.execPath,
      [
        `--import=${interceptPath}`,
        "--input-type=module",
        "-e",
        'const res = await fetch("https://preloaded.invalid/check?v=1"); if (res.status !== 200) process.exit(1);',
      ],
      { env: { ...process.env, DW_GATEWAY: String(gatewayPort) } },
    );
    assert.equal(gatewayHits.length, 1);
    assert.equal(gatewayHits[0].headers["x-dw-host"], "preloaded.invalid");
    assert.equal(gatewayHits[0].url, "/check?v=1");
  });
});
