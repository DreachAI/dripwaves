import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { HEIGHT, WIDTH, type WatchEvent } from "../browser/contract.ts";
import { startViewer } from "../viewer/server.ts";

const MALICIOUS_GOAL =
  '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script><svg onload="window.__xss=3">&lt;safe&gt; "Find" \'hiring\' leads';

const jsonl = (items: readonly WatchEvent[]) => items.map((item) => JSON.stringify(item)).join("\n") + "\n";

async function writeFrames(browser: Browser, dir: string): Promise<void> {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
  try {
    for (const [id, bg] of [[1, "#1040c0"], [2, "#c04010"]] as const) {
      await page.setContent(`<body style="margin:0;background:${bg}"></body>`);
      await writeFile(join(dir, `${id}.jpg`), await page.screenshot({ type: "jpeg", quality: 75 }));
    }
  } finally {
    await page.close();
  }
}

async function frameState(page: Page, expectedFrame: number) {
  const img = page.getByRole("img", { name: `Recorded browser viewport, frame ${expectedFrame}` });
  await img.waitFor({ state: "visible" });
  await page.locator("#overlay").waitFor({ state: "visible" });
  return img.evaluate((el) => {
    const image = el as HTMLImageElement;
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("missing 2d context");
    ctx.drawImage(image, 0, 0, 1, 1);
    const px = ctx.getImageData(0, 0, 1, 1).data;
    return {
      src: new URL(image.src).pathname,
      width: image.naturalWidth,
      height: image.naturalHeight,
      rgb: [px[0]!, px[1]!, px[2]!] as const,
    };
  });
}

async function assertCursorAt(
  page: Page,
  x: number,
  y: number,
  pressed: boolean,
): Promise<{ width: number; height: number }> {
  const img = await page.getByRole("img", { name: /Recorded browser viewport/ }).boundingBox();
  const ptr = await page.locator("#pointer").boundingBox();
  assert.ok(img && img.width > 0 && img.height > 0, "rendered viewport has positive size");
  assert.ok(ptr, "cursor overlay is visible");
  assert.ok(Math.abs(img.width / img.height - WIDTH / HEIGHT) < 0.05, "viewport keeps 1280x800 aspect ratio");
  const targetX = img.x + (img.width * x) / WIDTH;
  const targetY = img.y + (img.height * y) / HEIGHT;
  assert.ok(Math.abs(ptr.x - targetX) <= 3, `cursor x ${ptr.x} near ${targetX}`);
  assert.ok(Math.abs(ptr.y - targetY) <= 3, `cursor y ${ptr.y} near ${targetY}`);
  const detail = (await page.locator("#detail").textContent()) ?? "";
  assert.match(detail, pressed ? /\bDown\b/ : /\bUp\b/);
  if (pressed) {
    const ring = await page.locator("#ring").boundingBox();
    assert.ok(ring && ring.width > 0, "press ring is visible on press event");
    assert.ok(Math.abs(ring.x + ring.width / 2 - targetX) <= 2, "press ring x centered on cursor");
    assert.ok(Math.abs(ring.y + ring.height / 2 - targetY) <= 2, "press ring y centered on cursor");
  } else {
    assert.equal(await page.locator("#ring").isVisible(), false);
  }
  return { width: img.width, height: img.height };
}

test("viewer renders timeline, frame swaps, scaled cursor, replay and untrusted goal safely", {
  skip: !process.env.DW_CHROMIUM,
}, async (t) => {
  const watchDir = await mkdtemp(join(tmpdir(), "dw-viewer-"));
  t.after(() => rm(watchDir, { recursive: true, force: true }));
  const viewer = await startViewer(watchDir, { port: 0 });
  t.after(() => viewer.close());
  const browser = await chromium.launch({ executablePath: process.env.DW_CHROMIUM });
  t.after(() => browser.close());
  await writeFrames(browser, watchDir);

  const batch1: WatchEvent[] = [
    {
      seq: 1, ms: 0, kind: "start", frame: 1, step: 0, x: 120, y: 160, down: false, tab: 0, tabs: 2,
      options: { seat: "human", driver: "manual", goal: MALICIOUS_GOAL, steps: 20, seconds: 600 },
      stats: { posted: 1, touches: 0, agreed: 0 },
    },
    { seq: 2, ms: 100, kind: "frame", frame: 1, step: 1, x: 120, y: 160, down: false, tab: 0, tabs: 2 },
    { seq: 3, ms: 200, kind: "input", op: "move", frame: 1, step: 1, x: 320, y: 240, down: false, tab: 0, tabs: 2 },
    { seq: 4, ms: 300, kind: "input", op: "click", frame: 1, step: 1, x: 320, y: 240, down: true, tab: 0, tabs: 2 },
    {
      seq: 5, ms: 400, kind: "input", op: "click", frame: 1, step: 1, x: 320, y: 240, down: false, tab: 0, tabs: 2,
      stats: { posted: 1, touches: 1, agreed: 0 },
    },
  ];
  const batch2: WatchEvent[] = [
    {
      seq: 6, ms: 1800, kind: "frame", frame: 2, step: 2, x: 960, y: 600, down: false, tab: 0, tabs: 2,
      stats: { posted: 1, touches: 2, agreed: 1 },
    },
    {
      seq: 7, ms: 2000, kind: "end", frame: 2, step: 2, x: 960, y: 600, down: false, tab: 0, tabs: 2,
      status: "done", stats: { posted: 1, touches: 2, agreed: 1 },
    },
  ];
  const all = [...batch1, ...batch2];

  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const pageErrors: string[] = [];
  const dialogs: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });

  await page.goto(viewer.url);
  await page.waitForFunction(() => document.getElementById("status")?.textContent === "Waiting");
  const slider = page.getByRole("slider", { name: "Recording position" });
  const rows = page.getByLabel("Recorded actions").getByRole("button");
  assert.equal(await rows.count(), 0);
  assert.equal(await slider.isDisabled(), true);

  const eventsPath = join(watchDir, "events.jsonl");
  await writeFile(eventsPath, jsonl(batch1));
  const f1 = await frameState(page, 1);
  assert.equal(f1.src, "/frames/1.jpg");
  assert.deepEqual([f1.width, f1.height], [WIDTH, HEIGHT]);
  assert.ok(f1.rgb[2] > 150 && f1.rgb[0] < 60, `frame 1 decoded blue, got ${f1.rgb.join(",")}`);

  assert.equal(await page.locator("#status").textContent(), "Live");
  assert.equal(await page.locator("#seat").textContent(), "human seat");
  assert.equal(await page.locator("#driver").textContent(), "manual");
  assert.equal(await page.locator("#tab").textContent(), "Tab 1 of 2");
  assert.equal(await page.locator("#steps").textContent(), "1 / 20");
  assert.equal(await rows.count(), batch1.length);

  // Untrusted goal text must render strictly as plain text with zero injected DOM nodes or scripts.
  const goalCheck = await page.locator("#goal").evaluate((el) => ({
    text: el.textContent,
    children: el.childElementCount,
    injectedImgs: document.querySelectorAll('img[src="x"]').length,
    xss: (window as unknown as { __xss?: unknown }).__xss,
  }));
  assert.equal(goalCheck.text, MALICIOUS_GOAL);
  assert.equal(goalCheck.children, 0);
  assert.equal(goalCheck.injectedImgs, 0);
  assert.equal(goalCheck.xss, undefined);

  // Write score before appending frame 2 and terminal event so the first score fetch succeeds immediately.
  await writeFile(join(watchDir, "score.json"), JSON.stringify({ total: 87 }));
  await appendFile(eventsPath, jsonl(batch2));
  await page.getByRole("button", { name: "Replay", exact: true }).waitFor({ state: "visible" });
  await page.waitForFunction(() => document.getElementById("score")?.textContent === "Final score 87");

  const f2 = await frameState(page, 2);
  assert.equal(f2.src, "/frames/2.jpg");
  assert.deepEqual([f2.width, f2.height], [WIDTH, HEIGHT]);
  assert.ok(f2.rgb[0] > 150 && f2.rgb[2] < 60, `frame 2 decoded orange, got ${f2.rgb.join(",")}`);
  assert.equal(await page.locator("#status").textContent(), "Ended · Done");
  assert.equal(await page.locator("#steps").textContent(), "2 / 20");
  assert.equal(await page.locator("#posted").textContent(), "1");
  assert.equal(await page.locator("#touches").textContent(), "2");
  assert.equal(await page.locator("#agreed").textContent(), "1");
  assert.equal(await rows.count(), all.length);

  // Check restored cursor, press ring, frame swaps and no invented activity across an idle gap at wide size.
  const largeBox = await assertCursorAt(page, 960, 600, false);

  await slider.fill("300");
  const backTo1 = await frameState(page, 1);
  assert.equal(backTo1.src, "/frames/1.jpg");
  assert.ok(backTo1.rgb[2] > 150 && backTo1.rgb[0] < 60);
  await assertCursorAt(page, 320, 240, true);

  // Midpoint of the 400..1800ms idle gap must keep cursor at (320, 240) with no interpolation or phantom ring.
  await slider.fill("1100");
  assert.equal(await page.locator("#frame").textContent(), "Frame 1");
  assert.match((await page.locator("#detail").textContent()) ?? "", /^#5\b/);
  await assertCursorAt(page, 320, 240, false);

  await page.getByRole("button", { name: "Next event", exact: true }).click();
  const nextTo2 = await frameState(page, 2);
  assert.equal(nextTo2.src, "/frames/2.jpg");
  await assertCursorAt(page, 960, 600, false);

  // Resize to compact layout and verify cursor and press ring remain accurately scaled to the image box.
  await page.setViewportSize({ width: 540, height: 700 });
  await page.waitForFunction(
    (maxWidth) => {
      const img = document.getElementById("image");
      return Boolean(img && img.getBoundingClientRect().width < maxWidth);
    },
    largeBox.width * 0.7,
  );
  const smallBox = await assertCursorAt(page, 960, 600, false);
  assert.ok(largeBox.width > smallBox.width * 1.5, `expected two distinct sizes (${largeBox.width} vs ${smallBox.width})`);

  await slider.fill("300");
  await frameState(page, 1);
  await assertCursorAt(page, 320, 240, true);

  await page.getByRole("button", { name: "End", exact: true }).click();
  await frameState(page, 2);
  await assertCursorAt(page, 960, 600, false);

  // Replay from end: rewinds to frame 1, advances through frame 2, never invents intermediate cursor positions.
  await page.getByLabel("Playback speed").selectOption("4");
  await page.evaluate(() => {
    const pointer = document.getElementById("pointer");
    const frame = document.getElementById("frame");
    if (!pointer || !frame) throw new Error("missing viewer elements");
    const log = { coords: [] as string[], frames: [] as string[] };
    const record = () => {
      const coord = `${pointer.style.left},${pointer.style.top}`;
      if (log.coords.at(-1) !== coord) log.coords.push(coord);
      const label = frame.textContent ?? "";
      if (log.frames.at(-1) !== label) log.frames.push(label);
    };
    const obs = new MutationObserver(record);
    obs.observe(pointer, { attributes: true, attributeFilter: ["style"] });
    obs.observe(frame, { childList: true, characterData: true, subtree: true });
    (window as unknown as Record<string, unknown>).__replay = { log, stop: () => obs.disconnect() };
  });

  await page.getByRole("button", { name: "Replay", exact: true }).click();
  await page.waitForFunction(() => {
    const log = (window as unknown as { __replay?: { log: { frames: string[] } } }).__replay?.log;
    const label = document.getElementById("play")?.getAttribute("aria-label");
    return Boolean(log && log.frames.includes("Frame 1") && log.frames.at(-1) === "Frame 2" && label === "Replay");
  });

  const replay = await page.evaluate(() => {
    const state = (window as unknown as { __replay: { log: { coords: string[]; frames: string[] }; stop(): void } }).__replay;
    state.stop();
    return state.log;
  });

  const recordedCoords = new Set(all.map((e) => `${(e.x / WIDTH) * 100}%,${(e.y / HEIGHT) * 100}%`));
  assert.deepEqual(replay.frames, ["Frame 1", "Frame 2"]);
  assert.equal(replay.coords[0], `${(120 / WIDTH) * 100}%,${(160 / HEIGHT) * 100}%`);
  assert.equal(replay.coords.at(-1), `${(960 / WIDTH) * 100}%,${(600 / HEIGHT) * 100}%`);
  for (const coord of replay.coords) {
    assert.ok(recordedCoords.has(coord), `unexpected invented cursor coordinate during replay: ${coord}`);
  }
  await frameState(page, 2);
  await assertCursorAt(page, 960, 600, false);

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(dialogs, []);
});

test("single-timestamp runs stay paused, retry failed frames and skip scoring after failure", {
  skip: !process.env.DW_CHROMIUM,
}, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.DW_CHROMIUM });
  t.after(() => browser.close());
  const view = { ms: 30, frame: 1, step: 0, x: 12, y: 25, down: false, tab: 0, tabs: 1 };
  for (const status of ["error", "cancelled"]) {
    const dir = await mkdtemp(join(tmpdir(), "dw-viewer-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(join(dir, "events.jsonl"), jsonl([
      { ...view, seq: 1, kind: "start", options: { seat: "human", driver: "manual", goal: "Review", steps: 1, seconds: 60 } },
      { ...view, seq: 2, kind: "end", status },
    ]));
    const viewer = await startViewer(dir, { port: 0 });
    t.after(() => viewer.close());
    const page = await browser.newPage();
    let scoreRequests = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/score.json")) scoreRequests++;
    });
    await page.goto(viewer.url);
    await page.getByText("Frame 1 unavailable", { exact: true }).waitFor();
    await writeFrames(browser, dir);
    await page.locator("#events button[aria-current]").click();
    await frameState(page, 1);
    await page.getByRole("button", { name: "Previous event" }).click();
    await page.getByRole("button", { name: "Replay", exact: true }).click();
    assert.equal(await page.locator("#play").getAttribute("aria-label"), "Replay");
    assert.match(await page.locator("#detail").innerText(), /^#2\b/);
    assert.equal(await page.locator("#score").innerText(), "Not scored");
    assert.equal(scoreRequests, 0);
    await page.close();
  }
});
