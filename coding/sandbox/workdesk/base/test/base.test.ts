import { describe, expect, test } from "vitest";
import { z } from "zod";
import { WORKER_HANDLE } from "../contract.ts";
import type { Op } from "../op.ts";
import { Claim, Settlement } from "../routes.ts";
import { world } from "../testkit/world.ts";

const ping: Op<Record<string, never>, null, { status: "pinged" }> = {
  name: "base.ping",
  capability: "orders.read",
  input: z.object({}).strict(),
  read: () => Promise.resolve(null),
  decide: () => ({ status: "pinged" }),
  write: (_db, verdict) => Promise.resolve(verdict),
};

const stop = new AbortController();
const probe: Op<Claim, null, { status: "probing"; lane: "probe" }> = {
  name: "base.probe",
  capability: "orders.read",
  workerOnly: true,
  input: Claim,
  read: () => {
    stop.abort();
    return Promise.resolve(null);
  },
  decide: () => ({ status: "probing", lane: "probe" }),
  write: (_db, verdict) => Promise.resolve(verdict),
};
const settle: Op<Settlement, null, { status: "probed" }> = {
  name: "base.settle",
  capability: "orders.read",
  workerOnly: true,
  input: Settlement,
  read: () => Promise.resolve(null),
  decide: () => ({ status: "probed" }),
  write: (_db, verdict) => Promise.resolve(verdict),
};
const laneCalls: AbortSignal[] = [];
const w = await world({
  routes: { "activity.probe": { op: probe, settle } },
  lanes: {
    probe: (_plan, signal) => {
      laneCalls.push(signal);
      return Promise.resolve({ status: "sent" });
    },
  },
});

describe("the door", () => {
  test("binds row-level security to the workspace it enters", async () => {
    await w.rows`insert into order_item (id, workspace_id, kind, status, data, updated_at)
      values (uuidv7(), ${w.other.id}::uuid, 'repair', 'open', '{"title":"Theirs"}'::jsonb, now())`;
    const seen = await w.sql.transaction(async (tx) => {
      await tx.sql`select set_config('app.workspace_id', ${w.acme.id}::text, true)`;
      await tx.sql`set local role app`;
      return (await tx.sql<{ n: number }>`select count(*)::int as n from order_item`).rows;
    });
    expect(seen).toEqual([{ n: 0 }]);
    expect(await w.rows<{ n: number }>`select count(*)::int as n from order_item`).toEqual([{ n: 1 }]);
  });

  test("replays only for the same operation and caller in its workspace", async () => {
    const actorA = w.who(w.acme, "owner");
    const actorB = w.who(w.acme, "viewer");
    const system = { kind: "worker", workspaceId: w.acme.id, handle: WORKER_HANDLE } as const;
    const key = "request-1";
    expect(await Promise.all([w.press(ping, {}, actorA, key), w.press(ping, {}, actorA, key)])).toEqual([
      { status: "pinged" },
      { status: "pinged", replay: true },
    ]);
    expect(await w.press({ ...ping, name: "base.other" }, {}, actorA, key)).toMatchObject({ reason: "conflict" });
    for (const caller of [actorB, system]) {
      expect(await w.press(ping, {}, caller, key)).toMatchObject({ status: "refused", reason: "conflict" });
    }
    expect(await w.press(ping, {}, w.who(w.other, "owner"), key)).toEqual({ status: "pinged" });
    expect(await w.press(ping, {}, actorA, key)).toEqual({ status: "pinged", replay: true });

    const systemKey = "system-first";
    const [won, lost] = await Promise.all([w.press(ping, {}, system, systemKey), w.press(ping, {}, actorA, systemKey)]);
    expect(won).toEqual({ status: "pinged" });
    expect(lost).toMatchObject({ status: "refused", reason: "conflict" });
    expect(await w.press(ping, {}, system, systemKey)).toEqual({ status: "pinged", replay: true });
    expect(
      await w.rows`
      select request_key, data->>'actor' as actor from receipt
      where workspace_id = ${w.acme.id}::uuid and kind = 'command' order by request_key`,
    ).toEqual([
      { request_key: key, actor: w.acme.accounts.owner },
      { request_key: systemKey, actor: "system" },
    ]);
  });

  test("a receipt collision after the write checks the actor again and rolls back", async () => {
    const key = "late-collision";
    const collides: typeof ping = {
      ...ping,
      async write(db, verdict) {
        const winner = { op: ping.name, actor: "system", plan: { status: "systemonly" } };
        await db.tx`
          insert into receipt (id, workspace_id, kind, request_key, data, updated_at)
          values (uuidv7(), ${db.workspaceId}::uuid, 'command', ${key}::text,
            ${JSON.stringify(winner)}::jsonb, ${db.now}::timestamptz)`;
        return verdict;
      },
    };
    expect(await w.press(collides, {}, w.who(w.acme, "owner"), key)).toMatchObject({
      status: "refused",
      reason: "conflict",
    });
    expect(
      await w.rows`
      select id from receipt where workspace_id = ${w.acme.id}::uuid
        and kind = 'command' and request_key = ${key}::text`,
    ).toEqual([]);
  });

  test("admits a member, refuses a suspended workspace and an unknown one", async () => {
    expect(await w.press(ping, {}, w.who(w.acme, "viewer"))).toEqual({ status: "pinged" });
    await w.rows`update workspace set status = 'suspended' where id = ${w.other.id}::uuid`;
    expect(await w.press(ping, {}, w.who(w.other, "owner"))).toMatchObject({ reason: "workspace_suspended" });
    const nowhere = { ...w.who(w.acme, "owner"), workspaceId: "019a0000-0000-7000-8000-000000000000" };
    expect(await w.press(ping, {}, nowhere)).toMatchObject({ reason: "workspace_unknown" });
    expect(await w.press(ping, {}, { ...nowhere, handle: "" })).toMatchObject({ reason: "unauthenticated" });
  });
});

describe("the loop", () => {
  test("stopped while the route operation runs, it skips the lane and releases the row at once", async () => {
    const now = w.clock.now();
    const [row] = await w.rows<{ id: string }>`
      insert into activity (id, workspace_id, account_id, kind, status, due_at, data, updated_at)
      values (uuidv7(), ${w.acme.id}::uuid, ${w.acme.accounts.owner}::uuid, 'probe', 'queued', ${now}::timestamptz, '{}'::jsonb, ${now}::timestamptz)
      returning id`;
    expect(await w.beat(stop.signal)).toBe(1);
    expect(stop.signal.aborted).toBe(true);
    expect(laneCalls).toEqual([]);
    expect(await w.rows`select status, attempts, due_at from activity where id = ${row?.id}::uuid`).toEqual([
      { status: "queued", attempts: 1, due_at: now },
    ]);
  });
});
