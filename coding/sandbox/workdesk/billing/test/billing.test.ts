import { describe, expect, test } from "vitest";
import { WORKER_HANDLE, unitsOf, usdOf } from "@workdesk/base/contract";
import { id } from "@workdesk/base/id";
import { world } from "@workdesk/base/testkit/world";
import { open } from "@workdesk/orders/ops/open";
import { PRICES } from "../contract.ts";
import { hold } from "../ops/hold.ts";
import { meter } from "../ops/meter.ts";
import { lanes, routes } from "../routes.ts";

const w = await world({ routes, lanes });
const owner = w.who(w.acme, "owner");
const worker = { kind: "worker", handle: WORKER_HANDLE, workspaceId: w.acme.id } as const;

function receipts(kind: string): Promise<{ key: string; amount: string }[]> {
  return w.rows<{ key: string; amount: string }>`
    select request_key as key, to_char(amount_usd, 'FM999999990.0000') as amount from receipt
    where workspace_id = ${w.acme.id}::uuid and kind = ${kind}::text order by id`;
}

describe("prices and money", () => {
  test("come from prices.json and keep their sign", () => {
    expect(PRICES).toMatchObject({ webhook: "0.0100", notice: "0.0050" });
    expect(usdOf(-100)).toBe("-0.0100");
    expect(unitsOf("-0.0100")).toBe(-100);
    expect(usdOf(unitsOf("12.3456"))).toBe("12.3456");
  });
});

describe("billing.hold", () => {
  test("reserves priced units against the available balance, once per order", async () => {
    const orderId = id(w.clock.now());
    expect(await w.press(hold, { orderId, unit: "webhook", count: 3 }, owner)).toEqual({
      status: "held",
      orderId,
      amountUsd: "0.0300",
      availableUsd: "9.9700",
    });
    expect(await w.press(hold, { orderId, unit: "notice", count: 1 }, owner)).toMatchObject({
      amountUsd: "0.0300",
      replay: true,
    });
    expect(await w.press(hold, { orderId: id(w.clock.now()), unit: "webhook", count: 1000 }, owner)).toMatchObject({
      reason: "insufficient_funds",
    });
    expect(await w.press(hold, { orderId, unit: "webhook", count: 1 }, w.who(w.acme, "viewer"))).toMatchObject({
      reason: "capability_off",
    });
    expect(await receipts("hold")).toEqual([{ key: `hold:${orderId}`, amount: "0.0300" }]);
  });

  test("refuses when holds already exceed the balance", async () => {
    await w.rows`update workspace set data = data || '{"balance_usd":"0.0000"}'::jsonb where id = ${w.other.id}::uuid`;
    await w.rows`insert into receipt (id, workspace_id, kind, request_key, amount_usd, updated_at)
      values (uuidv7(), ${w.other.id}::uuid, 'hold', 'hold:old', 0.05, now())`;
    const stranger = w.who(w.other, "owner");
    expect(await w.press(hold, { orderId: id(w.clock.now()), unit: "webhook", count: 1 }, stranger)).toMatchObject({
      reason: "insufficient_funds",
    });
  });
});

describe("billing.meter", () => {
  test("charges a job once, releases its hold, and never double-deducts on retry", async () => {
    const orderId = id(w.clock.now());
    const jobId = id(w.clock.now());
    await w.press(hold, { orderId, unit: "webhook", count: 2 }, owner);
    const [funds] = await w.rows<{ balance: string }>`
      select data->>'balance_usd' as balance from workspace where id = ${w.acme.id}::uuid`;
    expect(await w.press(meter, { orderId, jobId, unit: "webhook" }, owner)).toMatchObject({ reason: "worker_only" });
    const first = await w.press(meter, { orderId, jobId, unit: "webhook" }, worker);
    expect(first).toMatchObject({ status: "metered", amountUsd: "0.0100" });
    expect(await w.press(meter, { orderId, jobId, unit: "webhook" }, worker)).toEqual({ ...first, replay: true });
    expect(await receipts("usage")).toEqual([{ key: `usage:webhook:${jobId}`, amount: "0.0100" }]);
    expect(await receipts("hold")).toContainEqual({ key: `hold:${orderId}`, amount: "0.0100" });
    const [after] = await w.rows<{ balance: string }>`
      select data->>'balance_usd' as balance from workspace where id = ${w.acme.id}::uuid`;
    expect(Number(funds?.balance) - Number(after?.balance)).toBeCloseTo(0.01, 6);
  });

  test("a command receipt under a usage key never suppresses the charge", async () => {
    const orderId = id(w.clock.now());
    const jobId = id(w.clock.now());
    const key = `usage:webhook:${jobId}`;
    expect(await w.press(open, { id: orderId, kind: "repair", data: { title: "Key" } }, owner, key)).toMatchObject({
      status: "opened",
    });
    expect(await w.press(meter, { orderId, jobId, unit: "webhook" }, worker)).toMatchObject({
      status: "metered",
      amountUsd: "0.0100",
    });
    expect(await receipts("usage")).toContainEqual({ key, amount: "0.0100" });
  });
});
