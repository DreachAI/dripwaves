import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import postgres from "postgres";
import type { NewLedgerEntry, RunConfig } from "../contract.ts";
import { createClock } from "../world/clock.ts";

function config(offsetFile: string, databaseUrl = "postgres://postgres@127.0.0.1:3102/postgres"): RunConfig {
  return {
    seed: 1, epoch: "2026-01-01T00:00:00.000Z", days: 90, mode: "rules", runDir: ".",
    gatewayPort: 3110, webPort: 3100, postgresPort: 3102, blobPort: 3103, databaseUrl,
    dripdataUrl: databaseUrl, publicUrl: "http://127.0.0.1:3100", offsetFile, model: { kind: "script" },
  };
}

test("world time follows the offset file and rejects invalid offsets", () => {
  const dir = mkdtempSync(join(tmpdir(), "dw-clock-"));
  try {
    const file = join(dir, "offset");
    writeFileSync(file, "+123.456s\n");
    const clock = createClock(config(file), () => false, () => {});
    const before = Date.now() + 123456;
    assert.ok(clock.now().getTime() >= before && clock.now().getTime() <= Date.now() + 123456);
    writeFileSync(file, "-42.250s\n");
    assert.ok(Math.abs(clock.now().getTime() - (Date.now() - 42250)) < 30);
    writeFileSync(file, "broken\n");
    assert.throws(() => clock.now(), /Invalid clock offset/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("in-flight work prevents quiescence without consulting the database", async () => {
  const clock = createClock(config("/unused"), () => true, () => {});
  assert.equal(await clock.quiescent(), false);
});

// Run only in a disposable Daytona sandbox with an EMPTY database named
// dripworld_clock_spike containing pinned core.sql and bootstrap.sql. Both the
// test and PostgreSQL must see the SAME file.
// Set DW_CLOCK_SPIKE_DATABASE_URL (loopback only), DW_CLOCK_SPIKE_OFFSET_FILE,
// and DW_CLOCK_SPIKE_PRELOAD (absolute path to libfaketime). The Postgres server
// must already be running with the README's faketime environment. The test
// writes the offset file and inserts/deletes a run row: never point it at data.
test("spike: live Node, PostgreSQL and claim_due follow a three-day jump", {
  skip: !process.env.DW_CLOCK_SPIKE_DATABASE_URL || !process.env.DW_CLOCK_SPIKE_OFFSET_FILE ||
    !process.env.DW_CLOCK_SPIKE_PRELOAD,
  timeout: 15_000,
}, async () => {
  const url = process.env.DW_CLOCK_SPIKE_DATABASE_URL!;
  const address = new URL(url);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(address.hostname), "sandbox database must be loopback");
  assert.equal(address.pathname, "/dripworld_clock_spike", "use a dedicated empty spike database");
  const file = process.env.DW_CLOCK_SPIKE_OFFSET_FILE!;
  const previous = readFileSync(file, "utf8");
  const sql = postgres(url, { max: 1 });
  const listener = postgres(url, { max: 1 });
  const child = spawn(process.execPath, ["-e",
    "process.stdin.on('data', () => console.log(Date.now()))"], {
    env: {
      ...process.env, LD_PRELOAD: process.env.DW_CLOCK_SPIKE_PRELOAD!,
      FAKETIME_TIMESTAMP_FILE: file, FAKETIME_NO_CACHE: "1", DONT_FAKE_MONOTONIC: "1",
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout });
  const childNow = async () => {
    const line = once(lines, "line");
    child.stdin.write("time\n");
    return Number((await line)[0]);
  };
  const entries: NewLedgerEntry[] = [];
  let busy = false;
  const clock = createClock(config(file, url), () => busy, (line) => entries.push(line));
  const id = randomUUID();
  const workspace = randomUUID();
  let notified = false;
  try {
    writeFileSync(file, "+0.000s\n");
    const due = new Date(clock.now().getTime() + 3 * 86_400_000);
    await sql`insert into run (id, workspace_id, kind, status, request_key, due_at, updated_at)
      values (${id}, ${workspace}, 'clock_spike', 'pending', ${id}, ${due}, now())`;
    const early = await sql`select id from claim_due('run', array['clock_spike'], 1) where id is not null`;
    assert.equal(early.length, 0, "a future row must not be claimed");
    // Listen after insertion so only the jump can produce this wake.
    await listener.listen("due", () => { notified = true; });
    await childNow(); // Keep the same Node process alive across the file change.
    busy = true;
    const jumping = clock.jump(new Date(due.getTime() + 86_400_000));
    await sleep(100);
    assert.equal(readFileSync(file, "utf8"), "+0.000s\n", "busy work must prevent a jump");
    const started = performance.now();
    busy = false;
    await jumping;
    assert.equal(entries.length, 1);
    assert.equal(entries[0].kind, "jump");
    assert.ok("data" in entries[0] && Array.isArray(entries[0].data.sessions), "jump records database sessions");
    assert.ok(Math.abs(clock.now().getTime() - due.getTime()) < 1000, "jump must stop at the earlier due row");
    const before = clock.now().getTime();
    const node = await childNow();
    const [{ at }] = await sql<{ at: Date }[]>`select clock_timestamp() as at`;
    const after = clock.now().getTime();
    assert.ok(node >= before - 100 && node <= after + 100, "Node must observe the changed file");
    assert.ok(at.getTime() >= before - 100 && at.getTime() <= after + 100, "PostgreSQL must observe the changed file");
    const claimed = await sql`select id from claim_due('run', array['clock_spike'], 1) where id is not null`;
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].id, id);
    const twice = await sql`select id from claim_due('run', array['clock_spike'], 1) where id is not null`;
    assert.equal(twice.length, 0, "claim lease prevents a duplicate");
    assert.ok(performance.now() - started < 2000, "row must be claimable within two real seconds");
    assert.equal(notified, true, "jump wakes the worker on due");
    const offset = readFileSync(file, "utf8");
    await clock.jump(new Date(clock.now().getTime() + 700));
    assert.equal(readFileSync(file, "utf8"), offset, "short gaps are waited rather than jumped");
    assert.equal(entries.length, 1);
  } finally {
    await sql`delete from run where id = ${id}`;
    writeFileSync(file, previous);
    child.kill();
    lines.close();
    await Promise.all([sql.end(), listener.end()]);
  }
});

test("an unchanged overdue row fails clearly, without jumping past work", {
  skip: !process.env.DW_CLOCK_SPIKE_DATABASE_URL,
  timeout: 20_000,
}, async () => {
  const url = process.env.DW_CLOCK_SPIKE_DATABASE_URL!;
  const address = new URL(url);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(address.hostname), "sandbox database must be loopback");
  assert.equal(address.pathname, "/dripworld_clock_spike", "use a dedicated empty spike database");
  const dir = mkdtempSync(join(tmpdir(), "dw-clock-stall-"));
  const file = join(dir, "offset");
  writeFileSync(file, "+0.000s\n");
  const sql = postgres(url, { max: 1 });
  const entries: NewLedgerEntry[] = [];
  const clock = createClock(config(file, url), () => false, (entry) => entries.push(entry));
  const id = randomUUID();
  const workspace = randomUUID();
  const first = new Date(Date.now() - 60_000);
  const changed = new Date(first.getTime() + 1_000);
  const target = new Date(Date.now() + 86_400_000);
  try {
    // claim_due applies no status filter to run, including done.
    await sql`insert into run (id, workspace_id, kind, status, request_key, due_at, updated_at)
      values (${id}, ${workspace}, 'clock_stuck', 'done', ${id}, ${first}, now())`;
    for (let i = 0; i < 3; i++) await clock.jump(target);
    await sql`update run set due_at = ${changed} where id = ${id}`;
    for (let i = 0; i < 9; i++) await clock.jump(target);
    await assert.rejects(clock.jump(target), (error: Error) => {
      assert.match(error.message, /Clock stalled: run/);
      assert.ok(error.message.includes(id));
      assert.match(error.message, /kind=clock_stuck.*due_at=.*remains overdue/);
      return true;
    });
    assert.equal(readFileSync(file, "utf8"), "+0.000s\n");
    assert.equal(entries.length, 0);
    await sql`delete from run where id = ${id}`;
    await clock.jump(new Date(Date.now() - 1_000));
    await sql`insert into run (id, workspace_id, kind, status, request_key, due_at, updated_at)
      values (${id}, ${workspace}, 'clock_stuck', 'done', ${id}, ${changed}, now())`;
    await clock.jump(target); // Removal and later reappearance start a fresh count.
  } finally {
    await sql`delete from run where id = ${id}`;
    await sql.end();
    rmSync(dir, { recursive: true, force: true });
  }
});
