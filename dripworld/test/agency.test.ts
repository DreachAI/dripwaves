import assert from "node:assert/strict";
import test from "node:test";
import postgres from "postgres";
import { plan, populate } from "../boot/agency.ts";
import { mintKeys } from "../boot/keys.ts";
import { seed, seedRows } from "../boot/seed.ts";
import { configOf } from "../cli.ts";
import { coldStart } from "../image/run.ts";
import { generate } from "../scenario/generate.ts";

const config = configOf({});

test("the agency knows previous submissions and clients, not the whole market", () => {
  for (const [seed, days] of [[1, 1], [7, 90], [42, 30]]) {
    const scenario = generate(seed, config.epoch, days);
    coldStart(scenario);
    const before = structuredClone(scenario);
    const agency = plan(scenario);
    assert.ok(agency.candidates.length >= 500);
    assert.ok(agency.contacts.length >= 100);
    assert.equal(agency.firms.filter(c => c.client).length, 30);
    assert.equal(agency.jobs.length, 30);
    assert.equal(agency.campaigns.length, 8);
    const known = new Set(agency.jobs.flatMap(j => [j.contact.id, ...j.shortlist.slice(0, 8).map(p => p.id)]));
    for (const p of before.people) p.private.warm = known.has(p.id);
    assert.deepEqual(scenario, before);
    assert.deepEqual(agency.roster.people, []);
    assert.deepEqual(agency.roster.companies, []);
    assert.deepEqual(agency.roster.pages, []);
    assert.deepEqual(agency.roster.referrals, []);
    const warmEmails = new Set<string>();
    for (const { candidate, buyers } of agency.campaigns) {
      assert.ok(known.has(candidate.id));
      assert.ok(buyers.length && buyers.every(b => b.email && !known.has(b.id) && b.focus === candidate.focus));
    }
    const profiles = new Map(scenario.pages.filter(p => p.kind === "profile" && p.publishedAt <= scenario.epoch)
      .map(p => [p.ownerId, p]));
    for (const p of [...agency.candidates, ...agency.contacts]) {
      const profile = profiles.get(p.id)!;
      assert.equal(profile.wrong.length, 0);
      assert.ok(profile.text.includes(p.name) && profile.text.includes(p.skills.join(", ")));
      if (p.email) {
        assert.ok(profile.text.includes(p.email));
        if (known.has(p.id)) warmEmails.add(p.email);
      }
      if (p.phone) assert.ok(profile.text.includes(p.phone));
    }
    assert.deepEqual(new Set(agency.warmEmails), warmEmails);
    assert.doesNotMatch(JSON.stringify(agency), /"private"|salaryFloor|feeCeilingPct|decisionMakerId/);
  }
});

test("populate rejects remote or redirected databases before connecting", async () => {
  const agency = plan(generate(config.seed, config.epoch, config.days));
  const keys = mintKeys();
  for (const databaseUrl of ["postgres://postgres@remote.example:3102/postgres", `${config.databaseUrl}?host=other`,
    config.dripdataUrl]) {
    await assert.rejects(populate({ ...config, databaseUrl }, agency, keys), /sandbox postgres/);
  }
});

// Disposable PG18 database with the pinned core.sql and bootstrap.sql; intentionally leaves the workspace for inspection.
const url = process.env.DW_AGENCY_TEST_DATABASE_URL;
test("a recruiter inherits a searchable bench, real placements and ready but unsent buyer pipelines",
  { skip: !url }, async () => {
    assert.match(url!, /^postgres(?:ql)?:\/\/postgres@127\.0\.0\.1:\d+\/dripworld_agency_test$/);
    const run = { ...config, databaseUrl: url!, postgresPort: Number(new URL(url!).port) };
    const scenario = generate(run.seed, run.epoch, run.days);
    coldStart(scenario);
    const agency = plan(scenario);
    const keys = mintKeys();
    const { workspace, accounts } = seedRows(scenario, keys);
    const recruiter = accounts.find(a => a.kind === "user" && a.data.role === "member" && a.data.seat === "recruiter")!;
    await seed(run, scenario, keys);
    await populate(run, agency, keys);
    const sql = postgres(url!, { max: 1 });
    try {
      const [totals] = await sql`with people as (select * from person where workspace_id = ${workspace.id}),
        jobs as (select * from job where owner_id = ${recruiter.id} and not confidential),
        available as (select id from people p where p.kind = 'candidate' and p.status = 'active'
          and (p.data->>'available_from')::date between ${run.epoch.slice(0, 10)}::date and ${run.epoch.slice(0, 10)}::date + 14
          and not exists (select from application a where a.person_id = p.id and a.status = 'placed'))
        select
          (select count(distinct p.id) from available p join application a on a.person_id = p.id
            where a.data->'submittal'->>'at' is not null) as available_soon,
          (select data->>'role' = 'member' and data->>'seat' = 'dialer' and not data ? 'paid'
            from account where id = ${recruiter.id}) as member_seat,
          (select count(*) from people where kind = 'candidate' and search is not null) as candidates,
          (select count(*) from people p join affiliation f on f.person_id = p.id and f.company_id = p.company_id
            where p.kind = 'contact' and f.kind = 'contact' and f.status = 'current') as contacts,
          (select count(*) from jobs j join company c on c.id = j.company_id
            where j.kind = 'job' and j.status = 'open' and c.kind = 'client') as openings,
          (select count(distinct p.id) from people p join application a on a.person_id = p.id
            join jobs j on j.id = a.job_id join people dest on dest.id = (a.data->'submittal'->>'to')::uuid
            where p.kind = 'candidate' and p.status = 'active' and j.kind = 'job' and j.status = 'closed'
              and a.kind <> 'suggested' and dest.company_id = j.company_id and a.data->'submittal'->>'profile' <> ''
              and (a.data->'submittal'->>'at')::timestamptz < ${run.epoch}) as bench,
          (select count(*) from placement l join application a on a.id = l.application_id
            join jobs j on j.id = a.job_id where a.status = 'placed' and l.bill_to_id = j.company_id) as placements,
          (select count(distinct j.id) from jobs j join available c on c.id = (j.data->>'candidate_id')::uuid
            join application a on a.job_id = j.id join people b on b.id = a.person_id
            where j.kind = 'campaign' and j.status = 'open' and b.kind = 'buyer'
              and a.kind = 'sourced' and a.status = 'sourced') as campaigns,
          (select count(*) from jobs where uuid_extract_version(id) <> 7 or uuid_extract_timestamp(id) >= ${run.epoch}) as bad_dates,
          (select count(*) from activity where workspace_id = ${workspace.id} and kind = 'message' and status <> 'sent') as pending,
          (select count(*) from activity r join activity m on m.id = r.parent_id
            where r.workspace_id = ${workspace.id} and r.kind = 'reply' and m.kind = 'message') as replies`;
      assert.ok(totals.candidates >= 500 && totals.contacts >= 100);
      assert.equal(totals.member_seat, true);
      assert.ok(totals.available_soon >= 40);
      assert.ok(totals.bench >= 150 && totals.placements > 0 && totals.replies > 0);
      assert.equal(Number(totals.openings), 30);
      assert.equal(Number(totals.campaigns), 8);
      assert.equal(Number(totals.bad_dates), 0);
      assert.equal(Number(totals.pending), 0);
    } finally {
      await sql.end();
    }
  });
