import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { decide, DECISION_ENDPOINT } from "../desk/decision.ts";

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
  }
});

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<{ port: number; endpoint: string }> {
  const server = createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return { port, endpoint: `http://127.0.0.1:${port}/v1/chat/completions` };
}

describe("desk decision", () => {
  it("defaults to fixed loopback 127.0.0.1:8080/v1/chat/completions and runs zero-inference baseline", async () => {
    assert.equal(DECISION_ENDPOINT, "http://127.0.0.1:8080/v1/chat/completions");

    let hits = 0;
    const stub = await listen((req, res) => {
      hits++;
      req.resume();
      res.writeHead(500).end();
    });
    const signal = new AbortController().signal;

    assert.deepEqual(
      await decide({ line: "Warm candidate referral: Ada Lovelace", excerpt: "Ada Lovelace - Staff Engineer | LinkedIn" }, null, signal, stub.endpoint),
      { save: true, requests: 0, inputTokens: 0, outputTokens: 0 },
    );
    assert.deepEqual(
      await decide({ line: "Warm candidate referral: Ada Lovelace", excerpt: "   " }, null, signal, stub.endpoint),
      { save: false, requests: 0, inputTokens: 0, outputTokens: 0 },
    );
    assert.deepEqual(
      await decide({ line: "Warm candidate referral: Ada Lovelace", excerpt: "" }, "local-qwen", signal, stub.endpoint),
      { save: false, requests: 0, inputTokens: 0, outputTokens: 0 },
    );
    assert.deepEqual(
      await decide({ line: "   ", excerpt: "Ada Lovelace - Staff Engineer | LinkedIn" }, "local-qwen", signal, stub.endpoint),
      { save: false, requests: 0, inputTokens: 0, outputTokens: 0 },
    );
    assert.deepEqual(
      await decide({ line: "Lead", excerpt: "Excerpt" }, "   ", signal, stub.endpoint),
      { save: false, requests: 0, inputTokens: 0, outputTokens: 0 },
    );
    assert.equal(hits, 0);

    const aborted = new AbortController();
    aborted.abort(new Error("pre-aborted"));
    await assert.rejects(decide({ line: "Lead", excerpt: "Excerpt" }, null, aborted.signal, stub.endpoint), /pre-aborted/);
    await assert.rejects(decide({ line: "Lead", excerpt: "Excerpt" }, "local-qwen", aborted.signal, stub.endpoint), /pre-aborted/);
    assert.equal(hits, 0);
  });

  it("sends one bounded text-only decision request without tools or secrets and reports honest usage", async () => {
    const received: {
      method?: string;
      url?: string;
      headers: IncomingMessage["headers"];
      body: {
        model: string;
        temperature: number;
        max_tokens: number;
        tools?: unknown;
        functions?: unknown;
        tool_choice?: unknown;
        messages: { role: string; content: unknown }[];
      };
    }[] = [];

    const responses = [
      {
        choices: [{ message: { role: "assistant", content: '{"decision":"save"}', tool_calls: null, function_call: null } }],
        usage: { prompt_tokens: 84, completion_tokens: 6 },
      },
      {
        choices: [{ message: { role: "assistant", content: '```json\n{"decision":"save"}\n```' } }],
        usage: { prompt_tokens: 91 },
      },
      {
        choices: [{ message: { role: "assistant", content: '{"decision":"skip"}' } }],
      },
      {
        choices: [{ message: { role: "assistant", content: '{"decision":"save"}' } }],
        usage: { prompt_tokens: -3, completion_tokens: 2.5 },
      },
    ];

    const stub = await listen(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      received.push({ method: req.method, url: req.url, headers: req.headers, body: JSON.parse(raw) });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(responses.shift()));
    });
    assert.notEqual(stub.port, 8080);

    const signal = new AbortController().signal;
    const leaky = Object.assign(
      { line: `Lead ${"A".repeat(900)}`, excerpt: `Profile ${"B".repeat(3_500)}` },
      { privateTruth: "CANARY_PRIVATE_TRUTH_9182" },
    );

    assert.deepEqual(await decide(leaky, "qwen-small", signal, stub.endpoint), {
      save: true, requests: 1, inputTokens: 84, outputTokens: 6,
    });
    assert.deepEqual(await decide({ line: "Lead 2", excerpt: "Matched profile 2" }, "qwen-small", signal, stub.endpoint), {
      save: true, requests: 1, inputTokens: 91, outputTokens: null,
    });
    assert.deepEqual(await decide({ line: "Lead 3", excerpt: "Matched profile 3" }, "qwen-small", signal, stub.endpoint), {
      save: false, requests: 1, inputTokens: null, outputTokens: null,
    });
    assert.deepEqual(await decide({ line: "Lead 4", excerpt: "Matched profile 4" }, "qwen-small", signal, stub.endpoint), {
      save: true, requests: 1, inputTokens: null, outputTokens: null,
    });

    assert.equal(received.length, 4);
    const first = received[0]!;
    assert.equal(first.method, "POST");
    assert.equal(first.url, "/v1/chat/completions");
    assert.equal(first.headers.authorization, undefined);
    assert.equal(first.headers["x-api-key"], undefined);
    assert.equal(first.headers.cookie, undefined);
    assert.equal(first.body.model, "qwen-small");
    assert.equal(first.body.temperature, 0);
    assert.ok(first.body.max_tokens > 0 && first.body.max_tokens <= 64);
    assert.equal(first.body.tools, undefined);
    assert.equal(first.body.functions, undefined);
    assert.equal(first.body.tool_choice, undefined);
    assert.equal(first.body.messages.length, 2);
    assert.equal(first.body.messages[0]?.role, "system");
    assert.equal(first.body.messages[1]?.role, "user");
    assert.equal(typeof first.body.messages[0]?.content, "string");
    assert.equal(typeof first.body.messages[1]?.content, "string");

    const userText = first.body.messages[1]!.content as string;
    assert.ok(userText.length < 2_600, "prompt text must stay bounded");
    assert.ok(!JSON.stringify(first.body).includes("CANARY_PRIVATE_TRUTH_9182"));
  });

  it("refuses bad endpoints, redirects, tool calls, malformed/non-strict replies, HTTP errors and oversize bodies without retrying", async () => {
    const signal = new AbortController().signal;
    const sample = { line: "Lead", excerpt: "Matched profile" };

    for (const badEndpoint of [
      "https://api.openai.com/v1/chat/completions",
      "http://localhost:8080/v1/chat/completions",
      "http://127.0.0.1:8080/v1/responses",
      "http://127.0.0.1:8080/v1/chat/completions?debug=1",
      "http://127.0.0.1/v1/chat/completions",
      "http://user:pass@127.0.0.1:8080/v1/chat/completions",
    ]) {
      await assert.rejects(decide(sample, "qwen-small", signal, badEndpoint), /Decision endpoint/, badEndpoint);
    }

    let redirected = 0;
    const redirectTarget = await listen((req, res) => {
      redirected++;
      req.resume();
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({ choices: [{ message: { content: '{"decision":"save"}' } }] }),
      );
    });
    let redirectorHits = 0;
    const redirector = await listen((req, res) => {
      redirectorHits++;
      req.resume();
      res.writeHead(302, { location: redirectTarget.endpoint }).end();
    });
    assert.deepEqual(await decide(sample, "qwen-small", signal, redirector.endpoint), {
      save: false, requests: 1, inputTokens: null, outputTokens: null,
    });
    assert.equal(redirectorHits, 1);
    assert.equal(redirected, 0);

    const cases: { name: string; status: number; body: string; chunked?: boolean; expectedUsage: [number | null, number | null] }[] = [
      { name: "http-500", status: 500, body: "internal error", expectedUsage: [null, null] },
      { name: "bad-json", status: 200, body: "{not-json", expectedUsage: [null, null] },
      { name: "empty-choices", status: 200, body: JSON.stringify({ choices: [] }), expectedUsage: [null, null] },
      {
        name: "empty-choices-with-usage",
        status: 200,
        body: JSON.stringify({ choices: [], usage: { prompt_tokens: 45, completion_tokens: 0 } }),
        expectedUsage: [45, 0],
      },
      {
        name: "malformed-choices-with-usage",
        status: 200,
        body: JSON.stringify({ choices: [{ message: { content: 123 } }], usage: { prompt_tokens: 47, completion_tokens: 3 } }),
        expectedUsage: [47, 3],
      },
      { name: "oversize", status: 200, body: " ".repeat(20_000), expectedUsage: [null, null] },
      { name: "oversize-chunked", status: 200, body: " ".repeat(20_000), chunked: true, expectedUsage: [null, null] },
      {
        name: "tool-calls",
        status: 200,
        body: JSON.stringify({
          choices: [{ message: { content: '{"decision":"save"}', tool_calls: [{ id: "1", type: "function" }] } }],
          usage: { prompt_tokens: 55, completion_tokens: 9 },
        }),
        expectedUsage: [55, 9],
      },
      {
        name: "function-call",
        status: 200,
        body: JSON.stringify({
          choices: [{ message: { content: '{"decision":"save"}', function_call: { name: "save", arguments: "{}" } } }],
          usage: { prompt_tokens: 56, completion_tokens: 10 },
        }),
        expectedUsage: [56, 10],
      },
      {
        name: "prose-prefix",
        status: 200,
        body: JSON.stringify({ choices: [{ message: { content: 'Save this: {"decision":"save"}' } }] }),
        expectedUsage: [null, null],
      },
      {
        name: "multi-json",
        status: 200,
        body: JSON.stringify({ choices: [{ message: { content: '{"decision":"save"}\n{"decision":"skip"}' } }] }),
        expectedUsage: [null, null],
      },
      {
        name: "extra-field",
        status: 200,
        body: JSON.stringify({
          choices: [{ message: { content: '{"decision":"save","reason":"looks good"}' } }],
          usage: { prompt_tokens: 40, completion_tokens: 12 },
        }),
        expectedUsage: [40, 12],
      },
      {
        name: "wrong-value",
        status: 200,
        body: JSON.stringify({ choices: [{ message: { content: '{"decision":"yes"}' } }] }),
        expectedUsage: [null, null],
      },
      {
        name: "wrong-key",
        status: 200,
        body: JSON.stringify({ choices: [{ message: { content: '{"save":true}' } }] }),
        expectedUsage: [null, null],
      },
      {
        name: "plain-text",
        status: 200,
        body: JSON.stringify({ choices: [{ message: { content: "save" } }] }),
        expectedUsage: [null, null],
      },
    ];

    let active = cases[0]!;
    let attempts = 0;
    const server = await listen((req, res) => {
      attempts++;
      req.resume();
      if (active.chunked) {
        res.writeHead(active.status, { "content-type": "application/json" });
        res.write(active.body.slice(0, 10_000));
        res.end(active.body.slice(10_000));
      } else {
        res.writeHead(active.status, {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(active.body)),
        }).end(active.body);
      }
    });

    for (const c of cases) {
      active = c;
      const before = attempts;
      const result = await decide(sample, "qwen-small", signal, server.endpoint);
      assert.deepEqual(
        result,
        { save: false, requests: 1, inputTokens: c.expectedUsage[0], outputTokens: c.expectedUsage[1] },
        c.name,
      );
      assert.equal(attempts - before, 1, `${c.name} must not retry`);
    }

    const closed = await listen((_req, res) => { res.end(); });
    const closedServer = servers.pop()!;
    await new Promise<void>((done) => {
      closedServer.close(() => done());
      closedServer.closeAllConnections();
    });
    assert.deepEqual(await decide(sample, "qwen-small", signal, closed.endpoint), {
      save: false, requests: 1, inputTokens: null, outputTokens: null,
    });
  });

  it("fails closed on timeout without retrying and propagates caller abort promptly", async () => {
    let hits = 0;
    const hanging = await listen((req, res) => {
      hits++;
      req.resume();
      res.on("close", () => res.destroy());
    });

    const timeoutResult = await decide(
      { line: "Lead", excerpt: "Matched profile" },
      "qwen-small",
      new AbortController().signal,
      hanging.endpoint,
      60,
    );
    assert.deepEqual(timeoutResult, { save: false, requests: 1, inputTokens: null, outputTokens: null });
    assert.equal(hits, 1);

    const controller = new AbortController();
    const pending = decide(
      { line: "Lead", excerpt: "Matched profile" },
      "qwen-small",
      controller.signal,
      hanging.endpoint,
      5_000,
    );
    const waitStart = performance.now();
    while (hits < 2 && performance.now() - waitStart < 2_000) await wait(5);
    assert.equal(hits, 2);

    const cancelStart = performance.now();
    controller.abort(new Error("desk-cancelled"));
    await assert.rejects(pending, /desk-cancelled/);
    assert.ok(performance.now() - cancelStart < 500);
  });
});
