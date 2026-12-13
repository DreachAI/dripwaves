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
import type { NewLedgerEntry, RunConfig, Scenario } from "../contract.ts";
import { createClock } from "../world/clock.ts";
import { assemble } from "../world/main.ts";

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
    await clock.jump(new Date(due.getTime() + 86_400_000));
    assert.equal(readFileSync(file, "utf8"), "+0.000s\n", "busy work must prevent a jump");
    const started = performance.now();
    busy = false;
    await clock.jump(new Date(due.getTime() + 86_400_000));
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

test("a newly queued earlier event fences an in-progress jump", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dw-clock-race-"));
  try {
    const epoch = "2026-01-01T00:00:00.000Z";
    const cfg = { ...config(join(dir, "offset")), runDir: dir, epoch, days: 1 };
    const teammates: Scenario["agency"]["teammates"] = [
      { id: "a", name: "a", email: "a@test.invalid", role: "owner" },
      { id: "b", name: "b", email: "b@test.invalid", role: "recruiter" },
      { id: "c", name: "c", email: "c@test.invalid", role: "staff" },
    ];
    const scenario: Scenario = {
      seed: 1, epoch, days: 1, agency: { name: "test", teammates }, companies: [], people: [], pages: [],
      referrals: [], referralGoodProbability: { hot: 0.7, warm: 0.45, cold: 0.2 },
      chaos: { duplicate: 0, reorder: 0, delayMaxS: 0, ambiguousCreate: 0, hook503: 0, rate429: 0 },
    };
    let time = Date.parse(epoch);
    const later = time + 3_600_000;
    const earlier = time + 1_800_000;
    let first = true;
    let fenced = false;
    const order: string[] = [];
    const world = assemble(cfg, scenario, {
      clock: (_config, busy) => ({
        now: () => new Date(time),
        quiescent: async () => { throw new Error("world must not run a second idle check"); },
        jump: async (to) => {
          if (first) {
            first = false;
            await Promise.resolve();
            world.ports.schedule(new Date(earlier).toISOString(), () => { order.push("earlier"); });
            fenced = busy();
          }
          if (!busy()) time = to.getTime();
        },
      }),
      decide: () => async () => [],
      email: async () => {},
      phone: async () => {},
    });
    world.ports.onStage(() => {});
    world.ports.schedule(new Date(later).toISOString(), () => { order.push("later"); });
    await world.run();
    assert.equal(fenced, true);
    assert.deepEqual(order, ["earlier", "later"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mailbox and non-mailbox dues remain exact without a safe inbox fence", {
  skip: !process.env.DW_CLOCK_SPIKE_DATABASE_URL,
  timeout: 10_000,
}, async () => {
  const url = process.env.DW_CLOCK_SPIKE_DATABASE_URL!;
  const address = new URL(url);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(address.hostname));
  assert.equal(address.pathname, "/dripworld_clock_spike");
  const dir = mkdtempSync(join(tmpdir(), "dw-clock-mail-"));
  const file = join(dir, "offset");
  writeFileSync(file, "+0.000s\n");
  const sql = postgres(url, { max: 1 });
  const entries: NewLedgerEntry[] = [];
  let busy = false;
  const clock = createClock(config(file, url), () => busy, (entry) => entries.push(entry));
  const workspace = randomUUID();
  const mailbox = randomUUID();
  const pending = randomUUID();
  const work = randomUUID();
  const base = Date.now();
  const target = new Date(base + 3_600_000);
  const emailDue = new Date(base + 120_000);
  const workDue = new Date(base + 60_000);
  const pendingDue = new Date(base + 30_000);
  try {
    const jumping = clock.jump(target);
    await sleep(100);
    busy = true;
    await jumping;
    assert.equal(readFileSync(file, "utf8"), "+0.000s\n", "newly busy work cancels the pending jump");
    busy = false;
    await sql`insert into account (id, workspace_id, kind, status, handle, due_at, data, updated_at)
      values (${mailbox}, ${workspace}, 'email', 'active', 'idle@test.invalid', ${emailDue},
        '{"read_at":"2026-01-01T00:00:00.000Z","cursor":"1","history":null}'::jsonb, now())`;
    await clock.jump(target);
    assert.ok(Math.abs(clock.now().getTime() - emailDue.getTime()) < 1000, "initialized email poll is not skipped");

    writeFileSync(file, "+0.000s\n");
    await sql`insert into run (id, workspace_id, kind, status, request_key, due_at, updated_at)
      values (${work}, ${workspace}, 'other_work', 'pending', ${work}, ${workDue}, now())`;
    await clock.jump(target);
    assert.ok(Math.abs(clock.now().getTime() - workDue.getTime()) < 1000, "non-mailbox work is not skipped");

    writeFileSync(file, "+0.000s\n");
    await sql`insert into account (id, workspace_id, kind, status, handle, due_at, data, updated_at)
      values (${pending}, ${workspace}, 'email', 'active', 'pending@test.invalid', ${pendingDue},
        '{"read_at":null,"cursor":null,"history":{"cursor":null,"after":null}}'::jsonb, now())`;
    await clock.jump(target);
    assert.ok(Math.abs(clock.now().getTime() - pendingDue.getTime()) < 1000, "uninitialized sync is not skipped");

    writeFileSync(file, "+0.000s\n");
    await sql`update account set due_at = ${new Date(base - 60_000)} where id = ${pending}`;
    const before = entries.length;
    await clock.jump(target);
    assert.equal(readFileSync(file, "utf8"), "+0.000s\n", "overdue mail must be claimed, not skipped");
    assert.equal(entries.length, before);
  } finally {
    await sql`delete from run where id = ${work}`;
    await sql`delete from account where id in (${mailbox}, ${pending})`;
    await sql.end();
    rmSync(dir, { recursive: true, force: true });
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
