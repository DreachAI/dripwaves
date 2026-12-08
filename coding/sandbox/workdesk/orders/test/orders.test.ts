import { describe, expect, test } from "vitest";
import { id } from "@workdesk/base/id";
import { planned } from "@workdesk/base/op";
import { world } from "@workdesk/base/testkit/world";
import { list } from "../ops/list.ts";
import { move } from "../ops/move.ts";
import { open } from "../ops/open.ts";
import { lanes, routes } from "../routes.ts";

const w = await world({ routes, lanes });
const owner = w.who(w.acme, "owner");

async function opened(title: string): Promise<string> {
  const verdict = await w.press(open, { id: id(w.clock.tick()), kind: "repair", data: { title } }, owner);
  if (!planned(verdict)) throw new Error(verdict.status);
  return verdict.orderId;
}

describe("orders.open", () => {
  test("opens once per client-minted id and replays the same id", async () => {
    const input = { id: id(w.clock.now()), kind: "install", data: { title: "Boiler" } };
    expect(await w.press(open, input, owner)).toEqual({ status: "opened", orderId: input.id });
    expect(await w.press(open, input, owner)).toEqual({ status: "opened", orderId: input.id, replay: true });
    expect(await w.rows`select count(*)::int as n from order_item where id = ${input.id}::uuid`).toEqual([{ n: 1 }]);
  });

  test("the door refuses strangers, missing capabilities and unknown keys", async () => {
    const input = { id: id(w.clock.now()), kind: "repair", data: { title: "Leak" } };
    expect(await w.press(open, input, w.who(w.acme, "viewer"))).toMatchObject({ reason: "capability_off" });
    expect(await w.press(open, input, { ...owner, handle: "nobody" })).toMatchObject({ reason: "unauthenticated" });
    expect(await w.press(open, { ...input, extra: 1 }, owner)).toMatchObject({ reason: "invalid_input" });
  });

  test("a request key replays the first verdict instead of running twice", async () => {
    const first = await w.press(open, { id: id(w.clock.now()), kind: "repair", data: { title: "A" } }, owner, "k1");
    const again = await w.press(open, { id: id(w.clock.now()), kind: "repair", data: { title: "B" } }, owner, "k1");
    expect(again).toEqual({ ...first, replay: true });
  });
});

describe("orders.move", () => {
  test("walks the state machine with revision fencing", async () => {
    const orderId = await opened("Pump");
    expect(await w.press(move, { orderId, revision: 1, to: "done" }, owner)).toMatchObject({
      reason: "transition_unknown",
    });
    expect(await w.press(move, { orderId, revision: 1, to: "assigned" }, owner)).toMatchObject({
      to: "assigned",
      revision: 2,
    });
    expect(await w.press(move, { orderId, revision: 1, to: "done" }, owner)).toMatchObject({ reason: "conflict" });
    expect(await w.press(move, { orderId, revision: 2, to: "done" }, owner)).toMatchObject({
      status: "moved",
      revision: 3,
    });
    expect(await w.press(move, { orderId, revision: 3, to: "cancelled" }, owner)).toMatchObject({
      reason: "order_closed",
    });
  });

  test("another workspace cannot see or move the order", async () => {
    const orderId = await opened("Private");
    const stranger = w.who(w.other, "owner");
    expect(await w.press(move, { orderId, revision: 1, to: "assigned" }, stranger)).toMatchObject({
      reason: "order_unknown",
    });
    expect(await w.press(list, {}, stranger)).toMatchObject({ rows: [], next: null });
  });
});

describe("orders.list", () => {
  test("pages by keyset, newest first, and filters by status", async () => {
    const ids = [await opened("One"), await opened("Two"), await opened("Three")];
    const page = await w.press(list, { page: { take: 2 } }, owner);
    if (!planned(page)) throw new Error(page.status);
    expect(page.rows.map((row) => row.id)).toEqual([ids[2], ids[1]]);
    expect(page.next).toBe(ids[1]);
    const rest = await w.press(list, { page: { take: 2, before: page.next } }, owner);
    expect(planned(rest) && rest.rows[0]?.id).toBe(ids[0]);
    expect(await w.press(list, { status: "cancelled" }, owner)).toMatchObject({ rows: [] });
  });
});
