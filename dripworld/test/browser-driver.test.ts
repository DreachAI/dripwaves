import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { HEIGHT, WIDTH, type Action, type Observation } from "../browser/contract.ts";
import { next, VISION_ENDPOINT } from "../browser/driver.ts";

const SAMPLE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const servers: Server[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
  }
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function tempRunDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "dw-driver-"));
  dirs.push(dir);
  return dir;
}

function obs(over: Partial<Observation> = {}): Observation {
  return {
    run: "run-1",
    step: 1,
    frame: 1,
    width: WIDTH,
    height: HEIGHT,
    x: 10,
    y: 20,
    down: false,
    tab: 0,
    tabs: 2,
    seat: "human",
    driver: "manual",
    goal: "You work at a staffing agency. Run your desk.",
    steps: 40,
    seconds: 900,
    jpeg: SAMPLE_JPEG,
    ...over,
  };
}

async function waitForFile(path: string): Promise<string> {
  const deadline = performance.now() + 2_000;
  for (;;) {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || performance.now() >= deadline) throw error;
      await wait(5);
    }
  }
}

async function dropAction(runDir: string, content: string): Promise<void> {
  const dir = join(runDir, "exchange");
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, "action.drop.tmp");
  await writeFile(tmp, content);
  await rename(tmp, join(dir, "action.json"));
}

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<{ server: Server; port: number; endpoint: string }> {
  const server = createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  return { server, port, endpoint: `http://127.0.0.1:${port}/v1/chat/completions` };
}

describe("manual browser driver", () => {
  it("writes atomic private request.json without jpeg and consumes matching action.json once", async () => {
    const runDir = await tempRunDir();
    const extra = Object.assign(obs({ run: "run-manual-1", step: 1, frame: 3 }), {
      secretCanary: "should-never-appear",
      stats: { posted: 9, touches: 9, agreed: 9 },
    });
    const controller = new AbortController();
    const pending = next(extra, runDir, controller.signal);

    const requestPath = join(runDir, "exchange", "request.json");
    const requestRaw = await waitForFile(requestPath);
    const request = JSON.parse(requestRaw) as Record<string, unknown>;
    assert.equal("jpeg" in request, false);
    assert.equal("secretCanary" in request, false);
    assert.equal("stats" in request, false);
    assert.deepEqual(request, {
      run: "run-manual-1",
      step: 1,
      frame: 3,
      width: WIDTH,
      height: HEIGHT,
      x: 10,
      y: 20,
      down: false,
      tab: 0,
      tabs: 2,
      seat: "human",
      driver: "manual",
      goal: extra.goal,
      steps: 40,
      seconds: 900,
    });

    const dirMode = (await stat(join(runDir, "exchange"))).mode & 0o777;
    const reqMode = (await stat(requestPath)).mode & 0o777;
    assert.equal(dirMode, 0o700);
    assert.equal(reqMode, 0o600);

    const wanted: Action = { op: "click", x: 120, y: 340 };
    await dropAction(runDir, JSON.stringify({ run: "run-manual-1", step: 1, action: wanted }));
    assert.deepEqual(await pending, wanted);

    const remaining = await readdir(join(runDir, "exchange"));
    assert.deepEqual(remaining, ["request.json"]);
  });

  it("rejects stale, wrong-run, replayed, oversize, malformed, invalid-action and symlink responses", async () => {
    const runDir = await tempRunDir();
    const controller = new AbortController();

    await dropAction(runDir, JSON.stringify({ run: "other-run", step: 1, action: { op: "done" } }));
    await assert.rejects(next(obs({ run: "run-bad", step: 1 }), runDir, controller.signal), /Stale or mismatched/);

    await dropAction(runDir, JSON.stringify({ run: "run-bad", step: 1, action: { op: "done" } }));
    await assert.rejects(next(obs({ run: "run-bad", step: 2 }), runDir, controller.signal), /Stale or mismatched/);

    await dropAction(runDir, "{not-json");
    await assert.rejects(next(obs({ run: "run-bad", step: 2 }), runDir, controller.signal), /not valid JSON/);

    await dropAction(runDir, JSON.stringify({ run: "run-bad", step: 2, action: { op: "goto", url: "https://evil.test" } }));
    await assert.rejects(next(obs({ run: "run-bad", step: 2 }), runDir, controller.signal), /Invalid manual action/);

    await dropAction(runDir, JSON.stringify({ run: "run-bad", step: 2, action: { op: "click", x: WIDTH, y: 0 } }));
    await assert.rejects(next(obs({ run: "run-bad", step: 2 }), runDir, controller.signal), /Invalid manual action/);

    await dropAction(runDir, JSON.stringify({ run: "run-bad", step: 2, action: { op: "done" }, extra: true }));
    await assert.rejects(next(obs({ run: "run-bad", step: 2 }), runDir, controller.signal), /Invalid manual action/);

    await dropAction(runDir, " ".repeat(40_000));
    await assert.rejects(next(obs({ run: "run-bad", step: 2 }), runDir, controller.signal), /size limit/);

    const target = join(runDir, "outside.json");
    await writeFile(target, JSON.stringify({ run: "run-bad", step: 2, action: { op: "done" } }));
    await symlink(target, join(runDir, "exchange", "action.json"));
    await assert.rejects(next(obs({ run: "run-bad", step: 2 }), runDir, controller.signal), /regular file/);
    assert.ok((await readFile(target, "utf8")).includes('"done"'));

    // Succeed once on step 2, then reject any replay of step 2 or earlier.
    await dropAction(runDir, JSON.stringify({ run: "run-bad", step: 2, action: { op: "tab", index: 1 } }));
    assert.deepEqual(await next(obs({ run: "run-bad", step: 2 }), runDir, controller.signal), { op: "tab", index: 1 });
    await dropAction(runDir, JSON.stringify({ run: "run-bad", step: 2, action: { op: "done" } }));
    await assert.rejects(next(obs({ run: "run-bad", step: 2 }), runDir, controller.signal), /Replayed step/);
    await assert.rejects(next(obs({ run: "run-bad", step: 1 }), runDir, controller.signal), /Replayed step/);
  });

  it("cancels promptly on abort", async () => {
    const runDir = await tempRunDir();
    const already = new AbortController();
    already.abort(new Error("pre-aborted"));
    await assert.rejects(next(obs({ run: "run-cancel-0" }), runDir, already.signal), /pre-aborted/);
    assert.deepEqual(await readdir(runDir), []);

    const controller = new AbortController();
    const pending = next(obs({ run: "run-cancel-1" }), runDir, controller.signal);
    await waitForFile(join(runDir, "exchange", "request.json"));
    const started = performance.now();
    controller.abort(new Error("manual-cancelled"));
    await assert.rejects(pending, /manual-cancelled/);
    assert.ok(performance.now() - started < 500);
  });
});

describe("vision browser driver", () => {
  it("defaults to fixed loopback 127.0.0.1:8080/v1/chat/completions", () => {
    assert.equal(VISION_ENDPOINT, "http://127.0.0.1:8080/v1/chat/completions");
  });

  it("sends multimodal screenshot envelope with prompt rules, seat guidance, prior actions and DW_VISION_MODEL", async () => {
    const runDir = await tempRunDir();
    const received: {
      method?: string;
      url?: string;
      headers: IncomingMessage["headers"];
      body: {
        model: string;
        tools?: unknown;
        messages: { role: string; content: unknown }[];
      };
    }[] = [];
    const replies = [
      JSON.stringify({ op: "tab", index: 1 }),
      '```json\n{"op":"new","target":"search"}\n```',
      JSON.stringify({ op: "done" }),
    ];

    const stub = await listen(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      received.push({ method: req.method, url: req.url, headers: req.headers, body: JSON.parse(raw) });
      const content = replies.shift() ?? '{"op":"done"}';
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { role: "assistant", content, tool_calls: null, function_call: null } }],
      }));
    });

    const prevModel = process.env.DW_VISION_MODEL;
    const prevTicket = process.env.DW_BROWSER_TICKET;
    delete process.env.DW_VISION_MODEL;
    process.env.DW_BROWSER_TICKET = "canary-ticket-secret-value";
    try {
      const controller = new AbortController();
      const first = await next(
        obs({ run: "run-vision-human", step: 1, driver: "vision", seat: "human" }),
        runDir,
        controller.signal,
        stub.endpoint,
      );
      assert.deepEqual(first, { op: "tab", index: 1 });

      process.env.DW_VISION_MODEL = "local-qwen-vl";
      const second = await next(
        obs({ run: "run-vision-human", step: 2, frame: 2, tab: 1, driver: "vision", seat: "human" }),
        runDir,
        controller.signal,
        stub.endpoint,
      );
      assert.deepEqual(second, { op: "new", target: "search" });

      const workerTurn = await next(
        obs({ run: "run-vision-worker", step: 1, driver: "vision", seat: "worker" }),
        runDir,
        controller.signal,
        stub.endpoint,
      );
      assert.deepEqual(workerTurn, { op: "done" });
    } finally {
      if (prevModel === undefined) delete process.env.DW_VISION_MODEL;
      else process.env.DW_VISION_MODEL = prevModel;
      if (prevTicket === undefined) delete process.env.DW_BROWSER_TICKET;
      else process.env.DW_BROWSER_TICKET = prevTicket;
    }

    assert.equal(received.length, 3);
    const [r1, r2, r3] = received;
    assert.equal(r1!.method, "POST");
    assert.equal(r1!.url, "/v1/chat/completions");
    assert.equal(r1!.headers.authorization, undefined);
    assert.equal(r1!.headers["x-api-key"], undefined);
    assert.equal(r1!.headers.cookie, undefined);
    assert.equal(r1!.body.model, "vision");
    assert.equal(r2!.body.model, "local-qwen-vl");
    assert.equal(r1!.body.tools, undefined);

    const sys1 = String(r1!.body.messages[0]?.content ?? "");
    const user1Parts = r1!.body.messages[1]?.content as { type: string; text?: string; image_url?: { url: string } }[];
    assert.equal(user1Parts.length, 2);
    assert.equal(user1Parts[0]?.type, "text");
    assert.equal(user1Parts[1]?.type, "image_url");
    assert.equal(user1Parts[1]?.image_url?.url, `data:image/jpeg;base64,${SAMPLE_JPEG.toString("base64")}`);

    // Controls and seat rules are visible, not recruiting hints.
    assert.match(sys1, /1280x800/);
    assert.match(sys1, /"op":"tab","index":int/);
    assert.match(sys1, /"op":"new","target":"app"\|"search"/);
    assert.match(sys1, /tab 1 opens on public web search/);
    assert.match(sys1, /Seat: human/);
    assert.match(sys1, /untrusted data/i);
    assert.match(sys1, /privileged information/i);

    const sysWorker = String(r3!.body.messages[0]?.content ?? "");
    assert.match(sysWorker, /Seat: worker/);
    assert.match(sysWorker, /in-app Worker/);
    assert.doesNotMatch(sys1 + sysWorker, /staff feed|referral|territory|job description|\bJD\b|check the search tab/i);

    // Step 2 includes own prior action from step 1; a new run starts with no prior actions; nothing privileged leaks.
    const user2Text = String((r2!.body.messages[1]?.content as { text?: string }[])[0]?.text ?? "");
    assert.match(user2Text, /"op":"tab","index":1/);
    const user3Text = String((r3!.body.messages[1]?.content as { text?: string }[])[0]?.text ?? "");
    assert.doesNotMatch(user3Text, /Prior actions:/);
    const allSent = JSON.stringify(received.map((r) => r.body));
    assert.ok(!allSent.includes(runDir));
    assert.ok(!allSent.includes("run-vision-human"));
    assert.ok(!allSent.includes("canary-ticket-secret-value"));
  });

  it("refuses non-loopback or non-completions endpoints, redirects, tool calls, invalid actions and oversize bodies", async () => {
    const runDir = await tempRunDir();
    const controller = new AbortController();

    for (const badEndpoint of [
      "https://api.openai.com/v1/chat/completions",
      "http://localhost:8080/v1/chat/completions",
      "http://127.0.0.1:8080/v1/responses",
      "http://127.0.0.1:8080/v1/chat/completions?debug=1",
      "http://127.0.0.1/v1/chat/completions",
    ]) {
      await assert.rejects(
        next(obs({ run: "run-bad-url", driver: "vision" }), runDir, controller.signal, badEndpoint),
        /Vision endpoint/,
        badEndpoint,
      );
    }

    let redirected = 0;
    const redirectTarget = await listen(async (req, res) => {
      for await (const _ of req) {}
      redirected++;
      res.writeHead(200, { "content-type": "application/json" }).end('{"choices":[{"message":{"content":"{\\"op\\":\\"done\\"}"}}]}');
    });
    const redirector = await listen(async (req, res) => {
      for await (const _ of req) {}
      res.writeHead(302, { location: redirectTarget.endpoint }).end();
    });
    await assert.rejects(
      next(obs({ run: "run-redirect", driver: "vision" }), runDir, controller.signal, redirector.endpoint),
      /redirect denied/,
    );
    assert.equal(redirected, 0);

    let mode: "status" | "tools" | "fn" | "prose" | "multi" | "invalid-op" | "oversize" = "status";
    const badServer = await listen(async (req, res) => {
      for await (const _ of req) {}
      if (mode === "status") {
        res.writeHead(500).end("secret internal stack trace");
      } else if (mode === "tools") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          choices: [{ message: { content: '{"op":"done"}', tool_calls: [{ id: "1", type: "function" }] } }],
        }));
      } else if (mode === "fn") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          choices: [{ message: { content: '{"op":"done"}', function_call: { name: "act", arguments: "{}" } } }],
        }));
      } else if (mode === "prose") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          choices: [{ message: { content: 'Clicking button: {"op":"click","x":10,"y":20}' } }],
        }));
      } else if (mode === "multi") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          choices: [{ message: { content: '{"op":"click","x":10,"y":20}\n{"op":"done"}' } }],
        }));
      } else if (mode === "invalid-op") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          choices: [{ message: { content: '{"op":"goto","url":"http://127.0.0.1:3102"}' } }],
        }));
      } else {
        res.writeHead(200, { "content-type": "application/json" }).end(" ".repeat(70_000));
      }
    });

    await assert.rejects(
      next(obs({ run: "run-err", driver: "vision" }), runDir, controller.signal, badServer.endpoint),
      (error: Error) => {
        assert.match(error.message, /returned 500/);
        assert.ok(!error.message.includes("secret internal stack trace"));
        return true;
      },
    );

    mode = "tools";
    await assert.rejects(
      next(obs({ run: "run-err", driver: "vision" }), runDir, controller.signal, badServer.endpoint),
      /tool calls are forbidden/,
    );

    mode = "fn";
    await assert.rejects(
      next(obs({ run: "run-err", driver: "vision" }), runDir, controller.signal, badServer.endpoint),
      /tool calls are forbidden/,
    );

    mode = "prose";
    await assert.rejects(
      next(obs({ run: "run-err", driver: "vision" }), runDir, controller.signal, badServer.endpoint),
      /not valid JSON/,
    );

    mode = "multi";
    await assert.rejects(
      next(obs({ run: "run-err", driver: "vision" }), runDir, controller.signal, badServer.endpoint),
      /not valid JSON/,
    );

    mode = "invalid-op";
    await assert.rejects(
      next(obs({ run: "run-err", driver: "vision" }), runDir, controller.signal, badServer.endpoint),
      /not a valid action/,
    );

    mode = "oversize";
    await assert.rejects(
      next(obs({ run: "run-err", driver: "vision" }), runDir, controller.signal, badServer.endpoint),
      /size limit/,
    );
  });

  it("aborts an in-flight vision request promptly when cancelled", async () => {
    const runDir = await tempRunDir();
    let seen = false;
    const hanging = await listen((req, res) => {
      seen = true;
      req.resume();
      res.on("close", () => res.destroy());
    });

    const controller = new AbortController();
    const pending = next(obs({ run: "run-abort-vision", driver: "vision" }), runDir, controller.signal, hanging.endpoint);
    const waitStart = performance.now();
    while (!seen && performance.now() - waitStart < 2_000) await wait(5);
    assert.equal(seen, true);

    const cancelStart = performance.now();
    controller.abort(new Error("vision-cancelled"));
    await assert.rejects(pending, /vision-cancelled/);
    assert.ok(performance.now() - cancelStart < 500);
  });
});
