import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import postgres from "postgres";
import { uuid } from "../boot/seed.ts";
import { configOf } from "../cli.ts";
import { observed, report, snapshot } from "../score/agency.ts";

type Snapshot = Awaited<ReturnType<typeof snapshot>>;

test("an idle populated agency earns nothing for prior work", () => {
  const before: Snapshot = new Map();
  for (const area of ["bench", "mpc", "clients", "ats", "notes", "messages", "tasks", "lists",
    "sequences", "calls", "interviews", "meetings", "hotlist"] as const) {
    before.set(area, { area, state: "done" });
  }
  const outcome = observed(before, new Map(before));
  assert.deepEqual(Object.keys(outcome.counts).sort(), [...before.keys()].sort());
  for (const count of Object.values(outcome.counts)) assert.deepEqual(count, { created: 0, changed: 0 });
  assert.ok(!("total" in outcome));
});

test("same-size replacement is new work; a board move and automated delivery are observed, not attributed", () => {
  const before: Snapshot = new Map([
    ["activity:1", { area: "notes", state: "sent" }],
    ["activity:2", { area: "messages", state: "queued" }],
    ["application:1", { area: "ats", state: "sourced:open:screen" }],
  ]);
  const after = new Map(before);
  after.delete("activity:1");
  after.set("activity:3", { area: "notes", state: "sent" });
  after.set("activity:2", { area: "messages", state: "sent" });
  after.set("application:1", { area: "ats", state: "sourced:open:shortlist" });
  const { counts } = observed(before, after);
  assert.deepEqual(counts.notes, { created: 1, changed: 0 });
  assert.deepEqual(counts.messages, { created: 0, changed: 1 });
  assert.deepEqual(counts.ats, { created: 0, changed: 1 });
});

// Only the disposable stack's fixture writer may populate native records.
test("private report counts native lists, MPC sequences, hotlist and calendar changes only in the seeded workspace",
  { skip: process.env.DW_STACK_SCORE_TEST_DATABASE_URL !== "postgres://postgres@127.0.0.1:3102/postgres" }, async () => {
    const config = { ...configOf({ seed: String(randomInt(1_000_000_000)) }, false, true),
      runDir: await mkdtemp(join(tmpdir(), "agency-")) };
    const sql = postgres(process.env.DW_STACK_SCORE_TEST_DATABASE_URL!, { max: 1 });
    const id = uuid(config.seed, config.epoch, "workspace");
    const person = randomUUID(), job = randomUUID(), sequence = randomUUID(), list = randomUUID();
    const message = randomUUID(), otherNote = randomUUID();
    try {
      await sql`insert into person (id, workspace_id, kind, status, name, updated_at)
        values (${person}, ${id}, 'candidate', 'active', 'Test', now())`;
      await sql`insert into job (id, workspace_id, kind, status, title, data)
        values (${job}, ${id}, 'campaign', 'open', 'Test', ${sql.json({ candidate_id: person })})`;
      await sql`insert into campaign (id, workspace_id, job_id, kind, status, name)
        values (${sequence}, ${id}, ${job}, 'sequence', 'active', 'Test')`;
      await sql`insert into enrollment (id, workspace_id, campaign_id, person_id, kind, status)
        values (uuidv7(), ${id}, ${sequence}, ${person}, 'sequence', 'active')`;
      await sql`insert into event (id, workspace_id, kind, status, due_at, updated_at)
        values (uuidv7(), ${id}, 'task', 'scheduled', now() + interval '1 year', now())`;
      const baseline = await snapshot(config);
      assert.equal(baseline.size, 5);
      await sql`update campaign set data = '{"steps":[{"id":"a"}]}' where id = ${sequence}`;
      await sql`update enrollment set status = 'paused' where campaign_id = ${sequence}`;
      await sql`insert into campaign (id, workspace_id, kind, status, name)
        values (${list}, ${id}, 'list', 'active', 'Test')`;
      await sql`insert into enrollment (id, workspace_id, campaign_id, person_id, kind, status)
        values (uuidv7(), ${id}, ${list}, ${person}, 'list', 'active')`;
      await sql`update event set status = 'done' where workspace_id = ${id}`;
      await sql`insert into event (id, workspace_id, kind, status, due_at, updated_at)
        select uuidv7(), ${id}, kind, 'scheduled', now() + interval '1 year', now()
        from unnest(array['call','interview','meeting']) as kind`;
      await sql`insert into activity (id, workspace_id, kind, status, data, updated_at)
        values (uuidv7(), ${id}, 'note', 'sent', '{"body":"private note"}', now()),
               (uuidv7(), ${id}, 'call', 'sent', '{}', now()),
               (${otherNote}, uuidv7(), 'note', 'sent', '{}', now())`;
      await sql`set app.operation = 'messaging.draft'`;
      await sql`insert into activity (id, workspace_id, kind, status, updated_at)
        values (${message}, ${id}, 'message', 'draft', now())`;
      const receipt = { changes: [{ at: "answer", to: { contacts: [{ status: "drafted", message_id: message }] } }] };
      await sql`insert into change (id, workspace_id, op, data)
        values (uuidv7(), ${id}, 'ats.draft_hotlist', ${sql.json(receipt)})`;
      await report(config, baseline);
      const file = join(config.runDir, "agency-outcome.json");
      const text = await readFile(file, "utf8");
      assert.equal((await stat(file)).mode & 0o077, 0);
      assert.ok(!text.includes("private note"));
      const { counts } = JSON.parse(text);
      assert.deepEqual(counts.tasks, { created: 0, changed: 1 });
      assert.deepEqual(counts.notes, { created: 1, changed: 0 });
      assert.deepEqual(counts.mpc, { created: 0, changed: 2 });
      assert.deepEqual(counts.lists, { created: 2, changed: 0 });
      assert.deepEqual(counts.calls, { created: 2, changed: 0 });
      assert.deepEqual(counts.interviews, { created: 1, changed: 0 });
      assert.deepEqual(counts.meetings, { created: 1, changed: 0 });
      assert.deepEqual(counts.hotlist, { created: 1, changed: 0 });
      assert.deepEqual(counts.messages, { created: 0, changed: 0 });
    } finally {
      await sql`delete from activity where id = ${otherNote}`;
      for (const table of ["change", "activity", "event", "enrollment", "campaign", "job", "person"]) {
        await sql`delete from ${sql(table)} where workspace_id = ${id}`;
      }
      await sql.end();
      await rm(config.runDir, { recursive: true });
    }
  });
