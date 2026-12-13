import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunConfig, WorldPorts } from "../contract.ts";
import { HEIGHT, WIDTH, type Browse, type InputEvent, type Session, type Stats,
  type Summary, type View, type WatchEvent } from "./contract.ts";
import { next } from "./driver.ts";
import { open } from "./session.ts";

// Playwright operations don't take a signal. On interruption, closing the
// session stops outstanding browser work; never resume the loop on late results.
async function interruptible<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const interrupted = Promise.withResolvers<never>();
  const abort = () => interrupted.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await Promise.race([work, interrupted.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function drive(config: RunConfig, world: WorldPorts, lines: readonly string[], options: Browse,
  stats: () => Stats, signal: AbortSignal, launch = open): Promise<Summary> {
  signal.throwIfAborted();
  const watch = join(config.runDir, "watch");
  mkdirSync(watch, { mode: 0o700 });
  const run = randomUUID();
  const start = performance.now();
  const deadline = start + options.seconds * 1000;
  const budget = AbortSignal.timeout(options.seconds * 1000);
  const stop = AbortSignal.any([signal, budget]);
  let session: Session | undefined, view: View | undefined;
  let seq = 0, frame = 0, step = 0, status = "error";
  let acting = false;

  function check() {
    stop.throwIfAborted();
    if (performance.now() >= deadline) throw new Error("Deadline");
  }
  function record(kind: WatchEvent["kind"], fields: Partial<WatchEvent>) {
    if (!view) return;
    const event: WatchEvent = { ...view, ...fields, kind, seq: ++seq, frame, step, ms: Math.floor(performance.now() - start) };
    appendFileSync(join(watch, "events.jsonl"), JSON.stringify(event) + "\n");
  }
  function input({ x, y, down, tab, tabs, op, count, dx, dy }: InputEvent) {
    if (!view || stop.aborted) return;
    view = { x, y, down, tab, tabs };
    record("input", { op, count, dx, dy });
  }
  function publish({ jpeg, x, y, down, tab, tabs }: View & { jpeg: Buffer }) {
    const tmp = join(watch, "frame.tmp");
    writeFileSync(tmp, jpeg);
    renameSync(tmp, join(watch, `${frame + 1}.jpg`));
    frame++;
    view = { x, y, down, tab, tabs };
    if (frame === 1) record("start", { options });
    record("frame", { stats: stats() });
    return { ...options, ...view, run, frame, step: step + 1, width: WIDTH, height: HEIGHT, jpeg };
  }

  const opening = launch(config, world, lines, input);
  try {
    session = await interruptible(opening, stop);
    for (;;) {
      check();
      const observation = publish(await interruptible(session.capture(), stop));
      if (status === "done" || step === options.steps) {
        if (status !== "done") status = "steps";
        break;
      }
      check();
      const action = await interruptible(next(observation, config.runDir, stop), stop);
      check();
      step++;
      if (action.op === "done") {
        status = "done";
      } else {
        acting = action.op !== "wait";
        await interruptible(session.act(action), stop);
        acting = false;
      }
    }
  } catch {
    signal.throwIfAborted();
    if (!budget.aborted && performance.now() < deadline) {
      status = "error";
      throw new Error("Browser run failed");
    }
    if (status !== "done") status = "time";
    // No new decisions after expiry. Allow only a bounded final screenshot.
    if (session && !acting) {
      const terminal = AbortSignal.any([signal, AbortSignal.timeout(1000)]);
      const last = await interruptible(session.capture(), terminal).catch(() => undefined);
      if (last) publish(last);
      signal.throwIfAborted();
    }
  } finally {
    try {
      record("end", { status: signal.aborted ? "cancelled" : status, stats: stats() });
    } finally {
      if (session) await session.close();
      else void opening.then((late) => late.close()).catch(() => {});
    }
  }
  return { status, steps: step };
}
