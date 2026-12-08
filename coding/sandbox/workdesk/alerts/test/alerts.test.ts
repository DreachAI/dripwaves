import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, test } from "vitest";
import { execute } from "@workdesk/base/execute";
import { loop } from "@workdesk/base/loop";
import { MINUTE_MS } from "@workdesk/base/refusals";
import { world } from "@workdesk/base/testkit/world";
import { choose } from "../ops/choose.ts";
import { raise } from "../ops/raise.ts";
import { lanes, routes } from "../routes.ts";

const w = await world({ routes, lanes });
const owner = w.who(w.acme, "owner");
const viewer = w.who(w.acme, "viewer");

interface NoticeRow {
  readonly status: string;
  readonly due_at: Date | null;
  readonly attempts: number;
}
function notices(workspaceId: string): Promise<NoticeRow[]> {
  return w.rows<NoticeRow>`
    select status, due_at, attempts from activity where workspace_id = ${workspaceId}::uuid order by id`;
}

describe("alerts.choose", () => {
  test("saves a choice set only against the set the chooser saw", async () => {
    expect(await w.press(choose, { seen: [], kinds: ["order_opened"] }, owner)).toEqual({
      status: "chosen",
      kinds: ["order_opened"],
    });
    expect(await w.press(choose, { seen: [], kinds: ["order_opened"] }, owner)).toMatchObject({ replay: true });
    expect(await w.press(choose, { seen: [], kinds: ["order_opened", "order_opened"] }, owner)).toMatchObject({
      reason: "invalid_input",
    });
    expect(await w.press(choose, { seen: ["order_opened", "order_opened"], kinds: [] }, owner)).toMatchObject({
      reason: "invalid_input",
    });
    expect(await w.press(choose, { seen: [], kinds: ["order_moved"] }, owner)).toMatchObject({ reason: "conflict" });
    expect(await w.press(choose, { seen: ["order_opened"], kinds: ["order_moved"] }, owner)).toMatchObject({
      kinds: ["order_moved"],
    });
  });
});

describe("alerts.raise and the notice lane", () => {
  test("queues a notice per subscribed account and sends it through the loop with a signal", async () => {
    await w.press(choose, { seen: [], kinds: ["dispatch_failed"] }, viewer);
    await w.press(choose, { seen: ["order_moved"], kinds: ["dispatch_failed"] }, owner);
    expect(await w.press(raise, { kind: "dispatch_failed", text: "Hook 7 failed" }, viewer)).toMatchObject({
      reason: "capability_off",
    });
    expect(await w.press(raise, { kind: "dispatch_failed", text: "Hook 7 failed" }, owner)).toEqual({
      status: "raised",
      notices: 2,
      dispatch: "activity.notice",
    });
    expect(await notices(w.other.id)).toEqual([]);
    const served = w.served([
      { status: "sent", code: 202 },
      { status: "busy", code: 503 },
    ]);
    expect(await w.beat()).toBe(2);
    const calls = served.calls();
    expect(calls.map((call) => [call.method, call.url, call.headers.get("content-type")])).toEqual([
      ["POST", "https://notify.example/in", "text/plain"],
      ["POST", "https://notify.example/in", "text/plain"],
    ]);
    expect(calls.every((call) => call.signal instanceof AbortSignal)).toBe(true);
    expect(await notices(w.acme.id)).toEqual([
      { status: "sent", due_at: null, attempts: 1 },
      { status: "queued", due_at: new Date(w.clock.now().getTime() + MINUTE_MS), attempts: 1 },
    ]);
    expect(await w.beat()).toBe(0);
    w.clock.tick(MINUTE_MS);
    expect(await w.beat()).toBe(1);
    expect(await notices(w.acme.id)).toMatchObject([{ status: "sent" }, { status: "sent", attempts: 2 }]);
  });
});

describe("the loop", () => {
  test("wakes on the bell a committed plan rings and stops when told", async () => {
    const stop = new AbortController();
    const running = loop(w.worker, stop.signal);
    w.served([{ status: "sent", code: 200 }]);
    const sent = async () => (await notices(w.acme.id)).filter((row) => row.status === "sent").length;
    const before = await sent();
    const ctx = { sql: w.sql, who: owner, clock: w.clock, wake: () => w.worker.bell.ring() };
    expect(await execute(raise, { kind: "dispatch_failed", text: "Hook 9 failed" }, ctx)).toMatchObject({ notices: 2 });
    for (let waited = 0; waited < 100 && (await sent()) < before + 2; waited += 1) await sleep(10);
    stop.abort();
    await running;
    expect(await sent()).toBe(before + 2);
  });
});
