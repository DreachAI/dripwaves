import { describe, expect, test, vi } from "vitest";
import { WORKER_HANDLE } from "@workdesk/base/contract";
import { id } from "@workdesk/base/id";
import { planned } from "@workdesk/base/op";
import { MINUTE_MS } from "@workdesk/base/refusals";
import { world } from "@workdesk/base/testkit/world";
import { open } from "@workdesk/orders/ops/open";
import { jobIdOf } from "../contract.ts";
import { deliver } from "../ops/deliver.ts";
import { queue } from "../ops/queue.ts";
import { settle } from "../ops/settle.ts";
import { lanes, routes } from "../routes.ts";

const w = await world({ routes, lanes });
const owner = w.who(w.acme, "owner");

async function opened(): Promise<string> {
  const orderId = id(w.clock.tick());
  await w.press(open, { id: orderId, kind: "repair", data: { title: "Hook" } }, owner);
  return orderId;
}

interface JobRow {
  readonly status: string;
  readonly attempts: number;
  readonly due_at: Date | null;
}
function job(jobId: string): Promise<JobRow[]> {
  return w.rows<JobRow>`select status, attempts, due_at from dispatch_job where id = ${jobId}::uuid`;
}
function usage(): Promise<{ n: number; balance: string }[]> {
  return w.rows<{ n: number; balance: string }>`
    select (select count(*)::int from receipt where workspace_id = ${w.acme.id}::uuid and kind = 'usage') as n,
      data->>'balance_usd' as balance from workspace where id = ${w.acme.id}::uuid`;
}

describe("dispatch.queue", () => {
  test("queues one job per order, derived from the order id, and replays", async () => {
    const orderId = await opened();
    const queued = await w.press(queue, { orderId }, owner);
    expect(queued).toEqual({ status: "queued", jobId: jobIdOf(orderId), dispatch: "dispatch_job.webhook" });
    expect(await w.press(queue, { orderId }, owner)).toEqual({ ...queued, replay: true });
    expect(await w.press(queue, { orderId }, w.who(w.other, "owner"))).toMatchObject({ reason: "order_unknown" });
    expect(await w.press(queue, { orderId: id(w.clock.now()) }, owner)).toMatchObject({ reason: "order_unknown" });
    w.served([{ status: "failed", code: 410 }]);
    expect(await w.beat()).toBe(1);
    expect(await job(jobIdOf(orderId))).toEqual([{ status: "failed", attempts: 1, due_at: null }]);
  });
});

describe("the webhook route", () => {
  test("delivers through the lane, settles, and meters usage exactly once across retries", async () => {
    const orderId = await opened();
    const jobId = jobIdOf(orderId);
    await w.press(queue, { orderId }, owner);
    const served = w.served([{ status: "busy" }, { status: "sent", code: 200 }]);
    expect(await w.beat()).toBe(1);
    expect(await job(jobId)).toEqual([
      { status: "queued", attempts: 1, due_at: new Date(w.clock.now().getTime() + MINUTE_MS) },
    ]);
    expect(await usage()).toEqual([{ n: 0, balance: "10.0000" }]);
    w.clock.tick(MINUTE_MS);
    expect(await w.beat()).toBe(1);
    expect(await job(jobId)).toEqual([{ status: "sent", attempts: 2, due_at: null }]);
    expect(await usage()).toEqual([{ n: 1, balance: "9.9900" }]);
    const [call] = served.calls();
    expect(call?.headers.get("x-workdesk-job")).toBe(jobId);
    expect(await call?.json()).toEqual({ job_id: jobId, order_id: orderId, attempt: 1 });
    expect(call?.signal).toBeInstanceOf(AbortSignal);
    expect(await w.beat()).toBe(0);
  });

  test("a stale claim is lost, and route operations are the worker's alone", async () => {
    const orderId = await opened();
    await w.press(queue, { orderId }, owner);
    const worker = { kind: "worker", handle: WORKER_HANDLE, workspaceId: w.acme.id } as const;
    const claim = { id: jobIdOf(orderId), stamp: "2000-01-01 00:00:00+00" };
    const stale = await w.press(deliver, claim, worker);
    expect(stale).toMatchObject({ reason: "lost_claim" });
    expect(planned(stale)).toBe(false);
    expect(await w.press(deliver, claim, owner)).toMatchObject({ reason: "worker_only" });
    expect(await w.press(settle, { claim, answer: { status: "sent" } }, owner)).toMatchObject({
      reason: "worker_only",
    });
    w.served([]);
    expect(await w.beat()).toBe(1);
  });

  test("stopping mid-beat aborts the lane in flight and releases the rows not yet handed off", async () => {
    const first = await opened();
    const second = await opened();
    await w.press(queue, { orderId: first }, owner);
    await w.press(queue, { orderId: second }, owner);
    const stop = new AbortController();
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const signal = init.signal ?? new AbortController().signal;
      signals.push(signal);
      stop.abort();
      return new Promise<Response>((_resolve, reject) => {
        if (signal.aborted) reject(new Error("aborted"));
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    });
    const now = w.clock.now();
    expect(await w.beat(stop.signal)).toBe(1);
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
    expect(await job(jobIdOf(first))).toEqual([
      { status: "queued", attempts: 1, due_at: new Date(now.getTime() + MINUTE_MS) },
    ]);
    expect(await job(jobIdOf(second))).toEqual([{ status: "queued", attempts: 1, due_at: now }]);
    w.served([]);
    expect(await w.beat()).toBe(1);
    expect(await job(jobIdOf(second))).toMatchObject([{ status: "sent", attempts: 2 }]);
  });
});
