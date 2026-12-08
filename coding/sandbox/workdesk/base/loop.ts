import { TABLES, WORKER_HANDLE, type Table } from "./contract.ts";
import { execute, type Ctx } from "./execute.ts";
import { planned, type Later, type Plan, type Refusal, type Verdict } from "./op.ts";
import type { Sql } from "./pool.ts";
import { BLOCKED_MS, SECOND_MS } from "./refusals.ts";
import { CLAIM_TAKE, type Claim, type Lanes, type Route, type Routes } from "./routes.ts";

const POLL_MS = 5 * SECOND_MS;
const LANE_MS = 30 * SECOND_MS;

export interface Clock {
  now(): Date;
  after(ms: number): AbortSignal;
}
export const wallClock: Clock = { now: () => new Date(), after: (ms) => AbortSignal.timeout(ms) };

export interface Bell {
  listen(): AbortSignal;
  ring(): void;
}
export function bell(): Bell {
  let waiting = new AbortController();
  return {
    listen: () => waiting.signal,
    ring: () => {
      const rung = waiting;
      waiting = new AbortController();
      rung.abort();
    },
  };
}

export interface Worker {
  readonly sql: Sql;
  readonly routes: Routes;
  readonly lanes: Lanes;
  readonly clock: Clock;
  readonly bell: Bell;
}

interface ClaimedRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly stamp: string;
}

export async function beat(worker: Worker, stop: AbortSignal = new AbortController().signal): Promise<number> {
  let handled = 0;
  for (const [due, route] of Object.entries(worker.routes)) {
    const [table, kind] = due.split(".");
    if (!route || !tableOf(table) || !kind || stop.aborted) continue;
    const now = worker.clock.now();
    const { rows } = await worker.sql.sql<ClaimedRow>`
      select id, workspace_id, stamp
      from claim_due(${table}::text, ${kind}::text, ${CLAIM_TAKE}::int, ${now}::timestamptz)`;
    for (const row of rows) {
      const claim: Claim = { id: row.id, stamp: row.stamp };
      if (stop.aborted) {
        await move(worker.sql, table, claim, now);
        continue;
      }
      await run(worker, route, table, row, claim, stop, now);
      handled += 1;
    }
  }
  return handled;
}

export async function loop(worker: Worker, stop: AbortSignal): Promise<void> {
  while (!stop.aborted) {
    const handled = await beat(worker, stop).catch((error: unknown) => {
      console.error("loop", error);
      return 0;
    });
    if (handled > 0) continue;
    await rest(AbortSignal.any([stop, worker.clock.after(POLL_MS), worker.bell.listen()]));
  }
}

function rest(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

function tableOf(name: string | undefined): name is Table {
  return TABLES.some((table) => table === name);
}

async function run(
  worker: Worker,
  route: Route,
  table: Table,
  row: ClaimedRow,
  claim: Claim,
  stop: AbortSignal,
  now: Date,
): Promise<void> {
  const ctx: Ctx = {
    sql: worker.sql,
    who: { kind: "worker", handle: WORKER_HANDLE, workspaceId: row.workspace_id },
    clock: worker.clock,
  };
  const verdict = await execute(route.op, claim, ctx);
  if (!planned(verdict)) return move(worker.sql, table, claim, dueOf(verdict, now));
  if (!verdict.lane) return;
  if (stop.aborted) return move(worker.sql, table, claim, now);
  const outcome = await handoff(worker, route, verdict, claim, ctx, stop);
  if (!planned(outcome)) await move(worker.sql, table, claim, dueOf(outcome, now));
}

async function handoff(
  worker: Worker,
  route: Route,
  plan: Plan,
  claim: Claim,
  ctx: Ctx,
  stop: AbortSignal,
): Promise<Verdict<Plan>> {
  const lane = plan.lane === undefined ? undefined : worker.lanes[plan.lane];
  if (!lane) throw new Error(`no lane is wired as ${plan.lane}`);
  const signal = AbortSignal.any([stop, worker.clock.after(LANE_MS)]);
  const answer = await lane(plan, signal, worker.clock.now());
  return execute(route.settle, { claim, answer }, ctx);
}

function dueOf(verdict: Refusal | Later, now: Date): Date {
  return verdict.status === "later" ? verdict.dueAt : new Date(now.getTime() + BLOCKED_MS);
}

async function move(sql: Sql, table: Table, claim: Claim, until: Date): Promise<void> {
  await sql.sql`select move_due(${table}::text, ${claim.id}::uuid, ${claim.stamp}::text, ${until}::timestamptz)`;
}
