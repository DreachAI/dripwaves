import { Who, type Capability, type Due } from "./contract.ts";
import { inputOf, invoke, planned, refuse, unwind, unwoundOf } from "./op.ts";
import type { Db, Op, Plan, Refusal, Tx, Verdict } from "./op.ts";
import type { Sql } from "./pool.ts";

export interface Ctx {
  readonly sql: Sql;
  readonly who: Who;
  readonly clock: { now(): Date };
  readonly receipt?: { readonly key: string };
  readonly wake?: (due: Due) => void;
}

export async function execute<I, F, O extends Plan>(op: Op<I, F, O>, input: unknown, ctx: Ctx): Promise<Verdict<O>> {
  const who = inputOf(Who, ctx.who);
  if ("status" in who) return refuse("unauthenticated");
  if (op.workerOnly && who.data.kind !== "worker") return refuse("worker_only");
  const parsed = inputOf(op.input, input);
  if ("status" in parsed) return parsed;
  const now = ctx.clock.now();
  try {
    const verdict = await ctx.sql.transaction(async (transaction) => {
      const tx: Tx = async <Row>(strings: TemplateStringsArray, ...values: readonly unknown[]) =>
        (await transaction.sql<Row>(strings, ...values)).rows;
      const db = await enter(tx, who.data, op.capability, now);
      if ("status" in db) throw unwind(db);
      const seen = ctx.receipt ? await replayed<O>(db, ctx.receipt.key) : null;
      if (seen) return seen;
      const written = await invoke(op, db, parsed.data);
      if (!planned(written)) throw unwind(written);
      if (ctx.receipt) await receipt(db, ctx.receipt.key, written);
      return written;
    });
    if (verdict.dispatch && !verdict.replay) ctx.wake?.(verdict.dispatch);
    return verdict;
  } catch (error) {
    const unwound = unwoundOf(error);
    if (unwound) return unwound;
    throw error;
  }
}

async function enter(tx: Tx, who: Who, capability: Capability, now: Date): Promise<Db | Refusal> {
  await tx`select set_config('app.workspace_id', ${who.workspaceId}::text, true)`;
  await tx`set local role app`;
  const [workspace] = await tx<{ status: string }>`
    select status from workspace where id = ${who.workspaceId}::uuid for update`;
  if (!workspace) return refuse("workspace_unknown");
  if (workspace.status !== "active") return refuse("workspace_suspended");
  if (who.kind === "worker") return { tx, workspaceId: who.workspaceId, accountId: null, principal: "worker", now };
  const [account] = await tx<{ id: string; capabilities: string[] }>`
    select id, capabilities from account
    where workspace_id = ${who.workspaceId}::uuid and handle = ${who.handle}::text`;
  if (!account) return refuse("unauthenticated");
  if (!account.capabilities.includes(capability)) return refuse("capability_off");
  return { tx, workspaceId: who.workspaceId, accountId: account.id, principal: "user", now };
}

async function replayed<O extends Plan>(db: Db, key: string): Promise<O | null> {
  const [row] = await db.tx<{ data: O }>`
    select data from receipt
    where workspace_id = ${db.workspaceId}::uuid and kind = 'command' and request_key = ${key}::text`;
  return row ? { ...row.data, replay: true } : null;
}

async function receipt(db: Db, key: string, plan: Plan): Promise<void> {
  await db.tx`
    insert into receipt (id, workspace_id, kind, request_key, data, updated_at)
    values (uuidv7(), ${db.workspaceId}::uuid, 'command', ${key}::text, ${JSON.stringify(plan)}::jsonb, ${db.now}::timestamptz)`;
}
