import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { chromium } from "playwright";
import type { RunConfig, WorldPorts } from "../contract.ts";
import { HEIGHT, WIDTH, type Action, type Browse, type WatchEvent } from "../browser/contract.ts";
import { controls } from "../browser/input.ts";
import { drive } from "../browser/loop.ts";

function fixture(t: TestContext) {
  const runDir = mkdtempSync(join(tmpdir(), "dw-loop-"));
  t.after(() => rmSync(runDir, { recursive: true }));
  const exchange = join(runDir, "exchange");
  mkdirSync(exchange, { mode: 0o700 });
  const events = (): WatchEvent[] => readFileSync(join(runDir, "watch/events.jsonl"), "utf8")
    .trimEnd().split("\n").map(line => JSON.parse(line));
  const cancel = new AbortController();
  const config = { runDir } as RunConfig;
  const options: Browse = { seat: "human", driver: "manual", goal: "Edit", steps: 2, seconds: 15 };
  const stats = () => ({ posted: 1, touches: 0, agreed: 0 });
  const run = (launch: Parameters<typeof drive>[6]) =>
    drive(config, {} as WorldPorts, [], options, stats, cancel.signal, launch);
  function respond(actions: Action[]) {
    let sent = 0;
    const operator = watch(exchange, (_, file) => {
      const request = join(exchange, "request.json");
      if (file !== "request.json" || !existsSync(request)) return;
      const { run, step, frame } = JSON.parse(readFileSync(request, "utf8"));
      if (step <= sent) return;
      assert.equal(step, ++sent);
      assert.equal(events().at(-1)?.frame, frame);
      assert.ok(existsSync(join(runDir, `watch/${frame}.jpg`)));
      writeFileSync(join(exchange, "answer"), JSON.stringify({ run, step, action: actions[step - 1] }));
      renameSync(join(exchange, "answer"), join(exchange, "action.json"));
    });
    t.after(() => operator.close());
  }
  return { runDir, exchange, events, run, cancel, options, respond };
}

test("manual decisions see committed Chromium frames; replay records actual presses but not text", {
  skip: !process.env.DW_CHROMIUM, timeout: 20000,
}, async t => {
  const { runDir, respond, events, run } = fixture(t);
  respond([{ op: "click", x: 320, y: 100 }, { op: "type", text: "hidden-canary" }]);
  const browser = await chromium.launch({ executablePath: process.env.DW_CHROMIUM });
  t.after(() => browser.close());
  const result = await run(async (_, __, ___, emit) => {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
    const { act, view } = controls(context, "about:blank", emit);
    const page = await context.newPage();
    await page.setContent("<input style='width:600px;height:200px'>");
    await act({ op: "tab", index: 0 });
    return {
      act,
      capture: async () => ({ ...view(), jpeg: await page.screenshot({ type: "jpeg" }) }),
      close: async () => {
        assert.equal(await page.inputValue("input"), "hidden-canary");
        await context.close();
      },
    };
  });
  assert.deepEqual(result, { status: "steps", steps: 2 });
  const log = events();
  assert.equal(log[0].kind, "start");
  assert.equal(log.at(-1)?.status, "steps");
  assert.deepEqual(log.filter(e => e.kind === "frame").map(e => e.frame), [1, 2, 3]);
  assert.deepEqual(log.filter(e => e.op === "click").map(e => [e.frame, e.x, e.y, e.down]),
    [[1, 320, 100, true], [1, 320, 100, false]]);
  assert.equal(readFileSync(join(runDir, "watch/3.jpg")).readUInt16BE(), 0xffd8);
  assert.equal(log.find(e => e.op === "type")?.count, "hidden-canary".length);
  assert.doesNotMatch(JSON.stringify(log), /hidden-canary|"jpeg"|about:blank|"op":"tab"/);
  log.forEach((event, i) => {
    assert.equal(event.seq, i + 1);
    assert.ok(event.ms >= (log[i - 1]?.ms ?? 0));
  });
});

for (const reason of ["time", "cancelled"] as const) {
  test(`manual request stops without an answer: ${reason}`, { timeout: 3000 }, async t => {
    const { run, cancel, options, events, exchange } = fixture(t);
    if (reason === "time") options.seconds = 1;
    const operator = watch(exchange, (_, file) => {
      if (file === "request.json" && reason === "cancelled") cancel.abort();
    });
    t.after(() => operator.close());
    let closed = false;
    const result = run(async () => ({
      capture: async () => ({ x: 0, y: 0, down: false, tab: 0, tabs: 2, jpeg: Buffer.from("frame") }),
      act: async () => assert.fail("no decision"),
      close: async () => { closed = true; },
    }));
    if (reason === "time") {
      assert.deepEqual(await result, { status: "time", steps: 0 });
      assert.equal(events().at(-1)?.frame, 2);
    } else await assert.rejects(result, { name: "AbortError" });
    assert.equal(events().at(-1)?.status, reason);
    assert.ok(closed);
  });
}

test("deadline during terminal capture preserves accepted done and its recording", { timeout: 4000 }, async t => {
  const { run, respond, options, events } = fixture(t);
  options.seconds = 1;
  respond([{ op: "done" }]);
  let captures = 0;
  const result = await run(async () => ({
    capture: async () => {
      if (++captures === 2) return new Promise<never>(() => {});
      return { x: 0, y: 0, down: false, tab: 0, tabs: 2, jpeg: Buffer.from("frame") };
    },
    act: async () => assert.fail("done is terminal"),
    close: async () => {},
  }));
  assert.deepEqual(result, { status: "done", steps: 1 });
  const log = events();
  assert.equal(log.at(-1)?.status, "done");
  await assert.rejects(run(async () => assert.fail("must not relaunch")), { code: "EEXIST" });
  assert.deepEqual(events(), log);
});

test("failed terminal capture leaves only the committed frame, without browser error details", { timeout: 3000 }, async t => {
  const { run, runDir, respond, events } = fixture(t);
  respond([{ op: "done" }]);
  let frames = 0, closed = false;
  await assert.rejects(run(async () => ({
    capture: async () => {
      if (++frames === 2) throw new Error("https://private.example/");
      return { x: 0, y: 0, down: false, tab: 0, tabs: 2, jpeg: Buffer.from("committed") };
    },
    act: async () => assert.fail("done is terminal"),
    close: async () => { closed = true; },
  })), { message: "Browser run failed" });
  assert.ok(closed);
  const log = events();
  assert.equal(log.at(-1)?.status, "error");
  assert.ok(log.every(event => event.frame === 1));
  assert.doesNotMatch(JSON.stringify(log), /private\.example/);
  assert.equal(readFileSync(join(runDir, "watch/1.jpg"), "utf8"), "committed");
});
