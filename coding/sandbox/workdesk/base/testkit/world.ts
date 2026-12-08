import { afterAll, vi } from "vitest";
import { CAPABILITIES, type Capability, type Who } from "../contract.ts";
import { execute } from "../execute.ts";
import { beat, bell, type Clock, type Worker } from "../loop.ts";
import type { Op, Plan, Verdict } from "../op.ts";
import { openPool, type Sql } from "../pool.ts";
import { MINUTE_MS } from "../refusals.ts";
import type { Answer, Lanes, Routes } from "../routes.ts";

const START = new Date("2026-01-05T17:00:00.000Z");
const HANDLES = { owner: [...CAPABILITIES], viewer: ["alerts.read", "orders.read"] } as const satisfies Record<
  string,
  readonly Capability[]
>;
type Handle = keyof typeof HANDLES;

interface Workspace {
  readonly id: string;
  readonly accounts: Readonly<Record<Handle, string>>;
}
interface TestClock extends Clock {
  tick(ms?: number): Date;
}
export interface World {
  readonly sql: Sql;
  readonly clock: TestClock;
  readonly acme: Workspace;
  readonly other: Workspace;
  readonly worker: Worker;
  who(workspace: Workspace, handle: Handle): Who;
  press<I, F, O extends Plan>(op: Op<I, F, O>, input: unknown, who: Who, key?: string): Promise<Verdict<O>>;
  beat(stop?: AbortSignal): Promise<number>;
  rows<Row>(strings: TemplateStringsArray, ...values: readonly unknown[]): Promise<Row[]>;
  served(answers: readonly Answer[]): { calls: () => readonly Request[] };
}

export async function world(wiring: { readonly routes: Routes; readonly lanes: Lanes }): Promise<World> {
  const sql = await openPool();
  afterAll(() => sql.close());
  let at = START;
  const clock: TestClock = {
    now: () => at,
    after: () => new AbortController().signal,
    tick: (ms = MINUTE_MS) => {
      at = new Date(at.getTime() + ms);
      return at;
    },
  };
  const worker: Worker = { sql, routes: wiring.routes, lanes: wiring.lanes, clock, bell: bell() };
  const rows: World["rows"] = async <Row>(strings: TemplateStringsArray, ...values: readonly unknown[]) =>
    (await sql.sql<Row>(strings, ...values)).rows;
  return {
    sql,
    clock,
    acme: await seed(rows, "Acme Field Services", "active"),
    other: await seed(rows, "Other Plumbing", "active"),
    worker,
    who: (workspace, handle) => ({ kind: "user", handle, workspaceId: workspace.id }),
    press: (op, input, who, key) =>
      execute(op, input, key === undefined ? { sql, who, clock } : { sql, who, clock, receipt: { key } }),
    beat: (stop?: AbortSignal) => beat(worker, stop),
    rows,
    served,
  };
}

async function seed(rows: World["rows"], name: string, status: string): Promise<Workspace> {
  const data = {
    balance_usd: "10.0000",
    webhook_url: "https://hooks.example/in",
    notice_url: "https://notify.example/in",
  };
  const [workspace] = await rows<{ id: string }>`
    insert into workspace (id, name, status, data, updated_at)
    values (uuidv7(), ${name}::text, ${status}::text, ${JSON.stringify(data)}::jsonb, ${START}::timestamptz) returning id`;
  if (!workspace) throw new Error("no workspace row");
  return {
    id: workspace.id,
    accounts: {
      owner: await account(rows, workspace.id, "owner", HANDLES.owner),
      viewer: await account(rows, workspace.id, "viewer", HANDLES.viewer),
    },
  };
}

async function account(
  rows: World["rows"],
  workspaceId: string,
  handle: Handle,
  capabilities: readonly Capability[],
): Promise<string> {
  const [row] = await rows<{ id: string }>`
    insert into account (id, workspace_id, handle, capabilities, data, updated_at)
    values (uuidv7(), ${workspaceId}::uuid, ${handle}::text, ${[...capabilities]}::text[], '{}'::jsonb, ${START}::timestamptz)
    returning id`;
  if (!row) throw new Error("no account row");
  return row.id;
}

function served(answers: readonly Answer[]): { calls: () => readonly Request[] } {
  const calls: Request[] = [];
  const queue = [...answers];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    calls.push(new Request(url, init));
    const answer = queue.shift() ?? { status: "sent", code: 200 };
    if (answer.status === "busy" && answer.code === undefined) return Promise.reject(new Error("socket hang up"));
    return Promise.resolve(new Response(null, { status: answer.code ?? 200 }));
  });
  return { calls: () => calls };
}
