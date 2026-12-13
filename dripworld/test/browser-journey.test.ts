import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { HEIGHT, WIDTH, type Action, type Browse, type WatchEvent } from "../browser/contract.ts";
import { VISION_ENDPOINT } from "../browser/driver.ts";
import { controls } from "../browser/input.ts";
import { drive } from "../browser/loop.ts";
import type { RunConfig, WorldPorts } from "../contract.ts";

const TYPED_SECRET = "canary-note-9472";
const DOM_CANARY = "DOM_ONLY_CANARY_8135";

// Self-contained visual fixture: each real user action (click, type, Enter) paints a larger
// deterministic binary grayscale noise band on the canvas so JPEG size strictly reflects the
// rendered state without exposing DOM state, URLs, or external assets.
const FIXTURE_HTML = `<!doctype html>
<meta charset="utf-8">
<style>
  html, body { margin: 0; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; background: #fff; }
  #bg { position: fixed; inset: 0; z-index: 0; }
  #open { position: fixed; left: 120px; top: 100px; width: 200px; height: 80px; z-index: 1; border: 0; background: #111; color: #fff; font: 20px sans-serif; }
  #form { position: fixed; left: 120px; top: 220px; z-index: 1; }
  #note { width: 320px; height: 50px; border: 2px solid #111; background: #fff; font: 20px sans-serif; }
</style>
<canvas id="bg" width="${WIDTH}" height="${HEIGHT}"></canvas>
<div hidden data-canary="${DOM_CANARY}">${DOM_CANARY}</div>
<button id="open" type="button">Open</button>
<form id="form" hidden><input id="note" type="text" autocomplete="off"></form>
<script>
  const expected = ${JSON.stringify(TYPED_SECRET)};
  const canvas = document.getElementById("bg");
  const ctx = canvas.getContext("2d");
  const openBtn = document.getElementById("open");
  const form = document.getElementById("form");
  const note = document.getElementById("note");
  window.journey = { clicks: [], typed: "", submitted: null };
  function paint(rows) {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, ${WIDTH}, ${HEIGHT});
    if (rows <= 0) return;
    const img = ctx.createImageData(${WIDTH}, rows);
    const data = img.data;
    let s = 0x12345678;
    for (let i = 0; i < data.length; i += 4) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const v = (s >>> 31) * 255;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, ${HEIGHT} - rows);
  }
  paint(0);
  openBtn.addEventListener("click", (e) => {
    window.journey.clicks.push([e.clientX, e.clientY]);
    form.hidden = false;
    note.focus();
    paint(88);
  });
  note.addEventListener("input", () => {
    window.journey.typed = note.value;
    if (note.value === expected) paint(272);
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (note.value !== expected) return;
    window.journey.submitted = note.value;
    openBtn.hidden = true;
    form.hidden = true;
    paint(800);
  });
</script>`;

type JourneyState = { clicks: [number, number][]; typed: string; submitted: string | null };
type Part = { type?: string; text?: string; image_url?: { url?: string } };
type ChatRequest = { model?: string; tools?: unknown[]; messages?: { role?: string; content?: string | Part[] }[] };

function jpegSize(jpeg: Buffer): { width: number; height: number } {
  assert.equal(jpeg.readUInt16BE(0), 0xffd8, "valid JPEG SOI");
  for (let i = 2; i + 4 < jpeg.length;) {
    if (jpeg[i] !== 0xff) break;
    while (i < jpeg.length && jpeg[i] === 0xff) i++;
    if (i >= jpeg.length) break;
    const marker = jpeg[i++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > jpeg.length) break;
    const length = jpeg.readUInt16BE(i);
    if (length < 2) break;
    if (((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) &&
        i + 7 <= jpeg.length) {
      return { height: jpeg.readUInt16BE(i + 3), width: jpeg.readUInt16BE(i + 5) };
    }
    i += length;
  }
  assert.fail("Missing JPEG SOF marker");
}

// Stateless pixel-only policy: decides purely from the decoded screenshot bytes, never step count or DOM.
function decideFromPixels(jpeg: Buffer): Action {
  if (jpeg.byteLength < 36_000) return { op: "click", x: 220, y: 140 };
  if (jpeg.byteLength < 150_000) return { op: "type", text: TYPED_SECRET };
  if (jpeg.byteLength < 430_000) return { op: "key", key: "Enter" };
  return { op: "done" };
}

function extractContent(messages: ChatRequest["messages"] = []): { promptText: string; images: string[] } {
  const texts: string[] = [];
  const images: string[] = [];
  for (const message of messages) {
    if (typeof message.content === "string") {
      texts.push(message.content);
      continue;
    }
    for (const part of message.content ?? []) {
      if (part.type === "text" && typeof part.text === "string") texts.push(part.text);
      if (part.type === "image_url" && typeof part.image_url?.url === "string") images.push(part.image_url.url);
    }
  }
  return { promptText: texts.join("\n"), images };
}

test("vision driver responds to rendered pixels, dispatches real click and keyboard, and records clean watch replay", {
  skip: !process.env.DW_CHROMIUM,
  timeout: 30_000,
}, async (t) => {
  const runDir = mkdtempSync(join(tmpdir(), "dw-journey-"));
  t.after(() => rmSync(runDir, { recursive: true, force: true }));

  const observed: { bytes: number; action: Action }[] = [];
  const serverErrors: unknown[] = [];
  const endpoint = new URL(VISION_ENDPOINT);
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, "POST");
      assert.equal(req.url, endpoint.pathname);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ChatRequest;
      assert.equal(body.model, process.env.DW_VISION_MODEL?.trim() || "vision");
      assert.equal(body.tools, undefined);

      const { promptText, images } = extractContent(body.messages);
      assert.ok(!promptText.includes(DOM_CANARY), "DOM text must never be sent to the vision model");
      assert.doesNotMatch(promptText, /<(?:button|input|canvas|form)\b/i);
      assert.equal(images.length, 1);
      const prefix = "data:image/jpeg;base64,";
      assert.ok(images[0]!.startsWith(prefix));
      const jpeg = Buffer.from(images[0]!.slice(prefix.length), "base64");
      assert.deepEqual(jpegSize(jpeg), { width: WIDTH, height: HEIGHT });

      const action = decideFromPixels(jpeg);
      observed.push({ bytes: jpeg.byteLength, action });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(action) } }] }));
    } catch (error) {
      serverErrors.push(error);
      res.writeHead(500).end();
    }
  });
  server.listen(Number(endpoint.port), endpoint.hostname);
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });

  const browser = await chromium.launch({ executablePath: process.env.DW_CHROMIUM });
  t.after(() => browser.close());

  let pageState: JourneyState | undefined;
  const options: Browse = {
    seat: "human",
    driver: "vision",
    goal: "Open the form, fill the code, and submit",
    steps: 6,
    seconds: 25,
  };
  const summary = await drive(
    { runDir } as RunConfig,
    {} as WorldPorts,
    [],
    options,
    () => ({ posted: 1, touches: 0, agreed: 0 }),
    new AbortController().signal,
    async (_config, _world, _lines, emit) => {
      const context = await browser.newContext({
        viewport: { width: WIDTH, height: HEIGHT },
        deviceScaleFactor: 1,
        acceptDownloads: false,
        serviceWorkers: "block",
      });
      await context.route(/.*/, (route) => route.abort());
      const { act, view } = controls(context, "about:blank", emit);
      const page = await context.newPage();
      await page.setContent(FIXTURE_HTML);
      await act({ op: "tab", index: 0 });
      return {
        act,
        capture: async () => ({
          ...view(),
          jpeg: await page.screenshot({ type: "jpeg", quality: 85, scale: "css" }),
        }),
        close: async () => {
          try {
            pageState = await page.evaluate(() => (window as unknown as { journey: JourneyState }).journey);
          } finally {
            await context.close();
          }
        },
      };
    },
  ).catch((error) => {
    if (serverErrors.length > 0) throw serverErrors[0];
    throw error;
  });

  assert.deepEqual(serverErrors, []);
  assert.deepEqual(summary, { status: "done", steps: 4 });
  assert.deepEqual(observed.map((entry) => entry.action), [
    { op: "click", x: 220, y: 140 },
    { op: "type", text: TYPED_SECRET },
    { op: "key", key: "Enter" },
    { op: "done" },
  ]);
  for (let i = 1; i < observed.length; i++) {
    assert.ok(observed[i]!.bytes > observed[i - 1]!.bytes, `frame ${i + 1} must reflect updated rendered pixels`);
  }
  assert.deepEqual(pageState, { clicks: [[220, 140]], typed: TYPED_SECRET, submitted: TYPED_SECRET });

  const rawWatch = readFileSync(join(runDir, "watch/events.jsonl"), "utf8");
  const events = rawWatch.trimEnd().split("\n").map((line) => JSON.parse(line) as WatchEvent);
  assert.equal(events[0]?.kind, "start");
  assert.deepEqual(events[0]?.options, options);
  assert.equal(events.at(-1)?.kind, "end");
  assert.equal(events.at(-1)?.status, "done");
  assert.equal(events.at(-1)?.frame, 5);
  assert.deepEqual(events.filter((e) => e.kind === "frame").map((e) => e.frame), [1, 2, 3, 4, 5]);
  for (let frame = 1; frame <= 5; frame++) {
    const jpeg = readFileSync(join(runDir, `watch/${frame}.jpg`));
    assert.deepEqual(jpegSize(jpeg), { width: WIDTH, height: HEIGHT });
    if (frame === 5) assert.ok(jpeg.byteLength >= 430_000, "final watch frame captures post-submit visual state");
  }
  assert.ok(events.some((e) => e.op === "move" && e.x === 220 && e.y === 140));
  assert.deepEqual(
    events.filter((e) => e.op === "click").map((e) => [e.frame, e.x, e.y, e.down]),
    [[1, 220, 140, true], [1, 220, 140, false]],
  );
  assert.equal(events.find((e) => e.op === "type")?.count, TYPED_SECRET.length);
  assert.equal(events.find((e) => e.op === "key")?.count, 1);
  events.forEach((event, index) => {
    assert.equal(event.seq, index + 1);
    assert.ok(event.ms >= (events[index - 1]?.ms ?? 0));
  });
  assert.ok(!rawWatch.includes(TYPED_SECRET), "typed text must not appear in watch logs");
  assert.ok(!rawWatch.includes("Enter"), "key name must not appear in watch logs");
  assert.ok(!rawWatch.includes(DOM_CANARY), "DOM text must not appear in watch logs");
  assert.ok(!rawWatch.includes("about:blank"), "URLs must not appear in watch logs");
  assert.ok(!rawWatch.includes('"text"'), "text field must not appear in watch logs");
  assert.ok(!rawWatch.includes('"jpeg"'), "jpeg payload must not appear in watch logs");
});
