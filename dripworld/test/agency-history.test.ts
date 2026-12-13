import assert from "node:assert/strict";
import { test } from "node:test";
import postgres from "postgres";
import { plan, populate } from "../boot/agency.ts";
import { history } from "../boot/history.ts";
import { mintKeys } from "../boot/keys.ts";
import { seed, seedRows } from "../boot/seed.ts";
import { configOf } from "../cli.ts";
import { coldStart } from "../image/run.ts";
import { generate } from "../scenario/generate.ts";

const url = process.env.DW_AGENCY_TEST_DATABASE_URL;

test("agency history links Inbox, candidate availability and manual follow-ups without queuing mail",
  { skip: !url }, async () => {
    assert.match(url!, /^postgres(?:ql)?:\/\/postgres@127\.0\.0\.1:\d+\/dripworld_agency_test$/);
    // Use a different workspace from agency.test.ts in the same disposable PG18 database.
    const run = { ...configOf({}), seed: 7, databaseUrl: url!, postgresPort: Number(new URL(url!).port) };
    const { epoch } = run;
    const scenario = generate(run.seed, epoch, run.days);
    coldStart(scenario);
    const agency = plan(scenario);
    const warm = new Set(scenario.people.filter(p => p.private.warm).map(p => p.id));
    const warmEmails = new Set([...agency.candidates, ...agency.contacts]
      .flatMap(p => warm.has(p.id) && p.email ? [p.email] : []));
    const keys = mintKeys();
    const rows = seedRows(scenario, keys);
    const workspace = rows.workspace.id;
    const recruiter = rows.accounts.find(a => a.kind === "user" && a.data.role === "member" && a.data.seat === "recruiter")!.id;
    const mailbox = rows.accounts.find(a => a.kind === "email" && a.owner_id === recruiter)!.id;
    await seed(run, scenario, keys);
    await populate(run, agency, keys);
    const sql = postgres(url!, { max: 1 });
    try {
      await sql.begin(async (tx) => {
        await tx`select set_config('app.workspace_id', ${workspace}, true)`;
        const timeline = () => tx`select * from activity where workspace_id = ${workspace} order by id`;
        const before = await timeline();
        await history(tx, workspace, recruiter, mailbox, { epoch, warmEmails: agency.warmEmails });
        const lines = await timeline();
        assert.deepEqual([...lines], [...before]);
        const messages = lines.filter(a => a.kind === "message");
        assert.ok(messages.every(a => warmEmails.has(a.data.to)));
        assert.ok(messages.some(a => !a.application_id && !a.company_id));
        assert.ok(lines.every(a => a.workspace_id === workspace && a.status === "sent" && a.updated_at < new Date(epoch)));
        assert.ok(lines.some(a => a.kind === "note" && a.account_id === recruiter && a.data.body));
        assert.ok(lines.some(a => a.kind === "message" && a.application_id && a.job_id && a.data.subject));
        assert.ok(lines.some(a => a.kind === "reply" && a.company_id && !a.job_id && a.data.subject.includes("Hiring at")));
        const replies = lines.filter(a => a.kind === "reply");
        assert.ok(replies.every(a => !("unread" in a.data)));
        assert.ok(replies.some(a => !("read_at" in a.data)));
        assert.ok(replies.some(a => Date.parse(a.data.read_at) > a.updated_at.getTime() &&
          Date.parse(a.data.read_at) < Date.parse(epoch)));
        for (const reply of replies) {
          const sent = lines.find(a => a.id === reply.parent_id);
          assert.ok(sent && sent.kind === "message" && sent.id < reply.id);
          assert.equal(sent.data.by, recruiter);
          assert.equal(sent.data.to, reply.data.from);
          assert.equal(sent.person_id, reply.person_id);
          assert.equal(sent.account_id, mailbox);
          assert.equal(reply.account_id, mailbox);
        }
        const waiting = await tx`select * from person where workspace_id = ${workspace} and due_at is not null`;
        assert.equal(waiting.length, replies.length);
        assert.ok(waiting.some(p => p.kind === "candidate" && p.data.available_from));
        const tasks = await tx`select * from event where workspace_id = ${workspace}`;
        assert.ok(tasks.every(t => t.owner_id === recruiter && t.kind === "task" && t.status === "scheduled" && !t.handle));
        assert.ok(tasks.every(t => Number.isFinite(t.due_at.getTime())));
        assert.ok(tasks.some(t => t.due_at < new Date(epoch)));
        assert.ok(tasks.some(t => t.due_at > new Date(epoch)));
      });
    } finally {
      await sql.end();
    }
  });
