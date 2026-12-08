import { describe, expect, test } from "vitest";
import { id } from "@workdesk/base/id";
import { world } from "@workdesk/base/testkit/world";
import { door, LANES, ROUTES } from "@workdesk/wiring/door";
import { handle } from "../server.ts";

const w = await world({ routes: ROUTES, lanes: LANES });
const front = door(w.sql, w.clock, w.worker.bell);

function post(op: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const request = new Request(`https://workdesk.example/ops/${op}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "x-workdesk-workspace": w.acme.id, "x-workdesk-handle": "owner", ...headers },
  });
  return handle(front, request);
}

describe("the web adapter", () => {
  test("turns a request into a press and a verdict into a status code", async () => {
    const orderId = id(w.clock.now());
    const opened = await post("orders.open", { id: orderId, kind: "repair", data: { title: "Sink" } });
    expect([opened.status, await opened.json()]).toEqual([200, { status: "opened", orderId }]);
    const stale = await post("orders.move", { orderId, revision: 9, to: "assigned" });
    expect([stale.status, await stale.json()]).toMatchObject([409, { reason: "conflict" }]);
    expect((await post("orders.list", {}, { "x-workdesk-handle": "" })).status).toBe(401);
    expect((await post("orders.list", {}, { "x-workdesk-handle": "viewer" })).status).toBe(200);
    const asViewer = { "x-workdesk-handle": "viewer" };
    expect((await post("orders.open", { id: orderId, kind: "repair", data: { title: "Sink" } }, asViewer)).status).toBe(
      403,
    );
    expect((await post("nothing.here", {})).status).toBe(400);
    expect((await post("dispatch.settle", {})).status).toBe(403);
    expect((await handle(front, new Request("https://workdesk.example/ops/orders.list"))).status).toBe(400);
  });

  test("an idempotency key replays the first answer", async () => {
    const key = { "idempotency-key": "web-1" };
    const first = await post("orders.open", { id: id(w.clock.now()), kind: "install", data: { title: "A" } }, key);
    const again = await post("orders.open", { id: id(w.clock.now()), kind: "install", data: { title: "B" } }, key);
    expect(await again.json()).toEqual({ ...(await first.json()), replay: true });
  });
});
