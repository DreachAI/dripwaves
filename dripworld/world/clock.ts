import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import postgres, { type Sql } from "postgres";
import type { Clock, NewLedgerEntry, RunConfig } from "../contract.ts";

// The world process itself runs on wall time; only Postgres, web and worker
// preload libfaketime. The offset file must already exist before they start.
export function createClock(config: RunConfig, busy: () => boolean, ledger: (line: NewLedgerEntry) => void): Clock {
  let blocked = "";
  let repeats = 0;

  function offset(): number {
    const text = readFileSync(config.offsetFile, "utf8").trim();
    if (!/^[+-]\d+(?:\.\d+)?s$/.test(text)) throw new Error(`Invalid clock offset: ${text}`);
    return Number(text.slice(0, -1)) * 1000;
  }

  function now(): Date {
    return new Date(Date.now() + offset());
  }

  async function quiet(sql: Sql): Promise<boolean> {
    if (busy()) return false;
    const idle = async () => {
      if (busy()) return false;
      // v2 connects as postgres and sets role=app, so pg_stat_activity.usename
      // is not necessarily "app". Conservatively count all client sessions.
      const [row] = await sql<{ busy: boolean }[]>`
        select exists (
          select 1 from pg_stat_activity
          where datname = current_database() and backend_type = 'client backend'
            and pid <> pg_backend_pid() and state is distinct from 'idle'
        ) as busy`;
      return !row.busy && !busy();
    };
    if (!(await idle())) return false;
    await sleep(300);
    return await idle();
  }

  async function quiescent(): Promise<boolean> {
    if (busy()) return false;
    const sql = postgres(config.databaseUrl, { max: 1, idle_timeout: 1 });
    try {
      return await quiet(sql);
    } finally {
      await sql.end();
    }
  }

  async function jump(to: Date): Promise<void> {
    if (!Number.isFinite(to.getTime())) throw new Error("Invalid jump target");
    if (busy()) return;
    const sql = postgres(config.databaseUrl, { max: 1, idle_timeout: 1 });
    try {
      if (!(await quiet(sql))) {
        // A busy database has no world event to consume before the next try.
        if (!busy()) await sleep(100);
        return;
      }
      const [row] = await sql<{ source: string | null; id: string | null; kind: string | null;
        due: Date | null; due_text: string | null }[]>`
        select queue.source, queue.id, queue.kind, queue.due_at as due, queue.due_at::text as due_text
        from (select 1) seed left join lateral (
          select * from (
            select 'activity' as source, id, kind, due_at from activity where status in ('draft', 'queued', 'wired')
            union all select 'event', id, kind, due_at from event where status in ('scheduled', 'active')
            union all select 'run', id, kind, due_at from run
            union all select 'account', id, kind, due_at from account
            union all select 'enrollment', id, kind, due_at from enrollment
            union all select 'room', id, kind, due_at from room
            union all select 'spend', id, kind, due_at from spend where status = 'held'
          ) candidates where due_at is not null and due_at < 'infinity'::timestamptz
          order by due_at, source, id limit 1
        ) queue on true`;
      if (busy()) return;
      const target = Math.min(to.getTime(), row.due?.getTime() ?? Infinity);
      const from = now();
      const gap = target - from.getTime();
      if (row.due && row.due.getTime() <= from.getTime() && row.due.getTime() <= to.getTime()) {
        const key = `${row.source}/${row.id}/${row.due_text}`;
        repeats = key === blocked ? repeats + 1 : 1;
        blocked = key;
        if (repeats >= 10) {
          throw new Error(`Clock stalled: ${row.source} ${row.id} kind=${row.kind} due_at=${row.due_text} remains overdue after ${repeats} idle checks`);
        }
      } else {
        blocked = "";
        repeats = 0;
      }
      if (gap > 0 && gap < 5_000) {
        const until = performance.now() + gap;
        while (performance.now() < until) {
          await sleep(Math.min(100, until - performance.now()));
          if (busy()) return;
        }
      } else if (gap >= 5_000) {
        const sessions = await sql<{ user: string; application: string; state: string | null;
          wait: string | null }[]>`
          select usename as "user", application_name as application, state, wait_event_type as wait
          from pg_stat_activity where datname = current_database() and backend_type = 'client backend'
            and pid <> pg_backend_pid()
          order by usename, application_name, state, wait_event_type`;
        if (busy() || sessions.some((session) => session.state !== "idle")) return;
        const seconds = (target - Date.now()) / 1000;
        writeFileSync(config.offsetFile, `${seconds >= 0 ? "+" : ""}${seconds.toFixed(3)}s\n`);
        ledger({ kind: "jump", data: { from: from.toISOString(), to: new Date(target).toISOString(),
          sessions: sessions.map((session) => ({ ...session })) } });
      }
      // Empty payload tells the v2 scheduler to recheck every queue.
      await sql`notify due`;
    } finally {
      await sql.end();
    }
  }

  return { now, quiescent, jump };
}
