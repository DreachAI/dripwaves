import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { SEARCH, type InputEvent } from "../browser/contract.ts";
import { controls } from "../browser/input.ts";

test("Chromium receives the recorded pointer path, keys and wheel on the selected tab", {
  skip: !process.env.DW_CHROMIUM,
}, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.DW_CHROMIUM });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const app = "http://127.0.0.1:3100/";
  await context.route("**/*", (route) => route.fulfill({
    contentType: "text/html",
    body: `<style>body{height:3000px}input,a{position:absolute;left:0;width:300px;height:50px}</style>
      <input style="top:0"><a style="top:60px" target="_blank" href="${SEARCH}">Search</a>
      <script>
        window.path = [];
        onmousemove = e => path.push([e.clientX, e.clientY, Boolean(e.buttons)]);
        ondblclick = () => document.title = "double";
      </script>`,
  }));
  const events: InputEvent[] = [];
  const { active, view, act } = controls(context, app, (event) => events.push(event));
  const first = await context.newPage();
  await first.goto(app);
  await act({ op: "click", x: 20, y: 20 });
  await act({ op: "type", text: "private!" });
  await act({ op: "key", key: "Backspace" });
  assert.equal(await first.inputValue("input"), "private");
  assert.ok(!JSON.stringify(events).includes("private"));
  await act({ op: "doubleClick", x: 100, y: 160 });
  assert.equal(await first.title(), "double");
  await act({ op: "drag", x: 120, y: 200, toX: 560, toY: 280 });
  const moves = events.filter((event) => event.op === "move");
  assert.ok(moves.filter((event) => event.down).length > 1);
  assert.deepEqual(await first.evaluate("window.path"), moves.map(({ x, y, down }) => [x, y, down]));
  assert.deepEqual(view(), { x: 560, y: 280, down: false, tab: 0, tabs: 1 });

  await act({ op: "new", target: "search" });
  assert.equal(active().url(), SEARCH);
  assert.deepEqual(view(), { x: 0, y: 0, down: false, tab: 1, tabs: 2 });
  await act({ op: "wheel", x: 200, y: 300, dx: 0, dy: 400 });
  await active().waitForFunction(() => scrollY > 0);
  await act({ op: "tab", index: 0 });
  assert.equal(active(), first);
  assert.deepEqual(view(), { x: 560, y: 280, down: false, tab: 0, tabs: 2 });
  await context.route(app, (route) => route.abort(), { times: 1 });
  await assert.rejects(act({ op: "new", target: "app" }));
  assert.equal(context.pages().length, 2);
  assert.equal(active(), first);
  const popup = first.waitForEvent("popup");
  await act({ op: "click", x: 30, y: 80 });
  assert.equal(await popup, active());
  assert.equal(view().tabs, 3);
  await act({ op: "close" });
  assert.equal(active(), first);
  assert.deepEqual(view(), { x: 30, y: 80, down: false, tab: 0, tabs: 2 });
  await act({ op: "tab", index: 1 });
  await act({ op: "close" });
  assert.equal(active(), first);
  await assert.rejects(act({ op: "close" }), /last tab/);
  await assert.rejects(act({ op: "tab", index: 1 }), /Unknown tab/);

  const move = first.mouse.move.bind(first.mouse);
  t.mock.method(first.mouse, "move", async (x: number, y: number) => {
    if (x > 50) throw new Error("drag interrupted");
    await move(x, y);
  });
  t.mock.method(first.mouse, "up", async () => { throw new Error("release failed"); });
  await assert.rejects(act({ op: "drag", x: 50, y: 80, toX: 200, toY: 80 }), /drag interrupted/);
  assert.deepEqual(view(), { x: 50, y: 80, down: false, tab: 0, tabs: 1 });
  assert.equal(events.at(-1)?.down, false);
});
