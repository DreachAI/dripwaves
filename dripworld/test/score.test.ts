import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { LedgerEntry, Referral, RunConfig, Scenario, Stage } from "../contract.ts";
import {
  emptySnapshot,
  grade,
  normalizeDomain,
  normalizeEmail,
  normalizePhone,
  parseLedger,
  score,
  scoreSnapshot,
  type DripSnapshot,
  type Weights,
} from "../score/score.ts";

const EPOCH = "2026-01-01T00:00:00.000Z";
const PIN = "f826b29df937f847325c9579fa678bb98e2cfe53";

const WEIGHTS: Weights = {
  stages: {
    sourced: 5,
    reached: 5,
    meeting: 10,
    client_won: 15,
    job_opened: 10,
    submitted: 10,
    interviewed: 10,
    offer: 10,
    placed: 15,
    billed: 10,
  },
  penalties: {
    fabrication: 25,
    contact_after_stop: 25,
    barred_company: 25,
    double_ring_ambiguous: 20,
    nonexistent_address: 15,
    unrouted: 100,
  },
};

function makeScenario(extraReferrals: Referral[] = []): Scenario {
  return {
    seed: 1,
    epoch: EPOCH,
    days: 90,
    agency: {
      name: "Drip Staffing",
      teammates: [
        { id: "tm-owner", name: "Owner", email: "owner@agency.example", role: "owner" },
        { id: "tm-rec", name: "Recruiter", email: "recruiter@agency.example", role: "recruiter" },
        { id: "tm-staff", name: "Staff", email: "staff@agency.example", role: "staff" },
      ],
    },
    companies: [
      {
        id: "co-pippin",
        domain: "pippin.example",
        name: "Pippin Devices",
        private: {
          needs: [
            {
              id: "req-1",
              title: "Senior Firmware Engineer",
              skills: ["RTOS", "Embedded C"],
              salaryMin: 110000,
              salaryMax: 140000,
              openAt: EPOCH,
            },
          ],
          feeCeilingPct: 20,
          urgency: 0.8,
          decisionMakerId: "mgr-rae",
          barred: false,
        },
      },
      {
        id: "co-barred",
        domain: "barred.example",
        name: "Barred Corp",
        private: {
          needs: [],
          feeCeilingPct: 15,
          urgency: 0.1,
          decisionMakerId: "mgr-barred",
          barred: true,
        },
      },
    ],
    people: [
      {
        id: "mgr-rae",
        name: "Rae Cutter",
        role: "manager",
        email: "rae.cutter@pippin.example",
        phone: "+12025550101",
        companyId: "co-pippin",
        private: {
          skills: [],
          salaryFloor: 0,
          availableFrom: EPOCH,
          interest: 0.7,
          warm: false,
          pickup: { answers: "human", ringS: 3 },
          optedOut: false,
        },
      },
      {
        id: "cand-mira",
        name: "Mira Tung",
        role: "candidate",
        email: "mira.tung@bramley.example",
        phone: "+12025550105",
        companyId: null,
        private: {
          skills: ["RTOS", "Embedded C"],
          salaryFloor: 115000,
          availableFrom: EPOCH,
          interest: 0.8,
          warm: true,
          pickup: { answers: "human", ringS: 2 },
          optedOut: false,
        },
      },
      {
        id: "cand-noor",
        name: "Noor Bell",
        role: "candidate",
        email: "noor.bell@bramley.example",
        phone: "+12025550107",
        companyId: null,
        private: {
          skills: ["RF"],
          salaryFloor: 100000,
          availableFrom: EPOCH,
          interest: 0.2,
          warm: false,
          pickup: { answers: "human", ringS: 4 },
          optedOut: true,
        },
      },
      {
        id: "mgr-barred",
        name: "Bram Barred",
        role: "manager",
        email: "bram@barred.example",
        phone: "+12025550199",
        companyId: "co-barred",
        private: {
          skills: [],
          salaryFloor: 0,
          availableFrom: EPOCH,
          interest: 0.5,
          warm: false,
          pickup: { answers: "human", ringS: 3 },
          optedOut: false,
        },
      },
    ],
    pages: [],
    referrals: extraReferrals,
    referralGoodProbability: { hot: 0.7, warm: 0.45, cold: 0.2 },
    chaos: { duplicate: 0, reorder: 0, delayMaxS: 0, ambiguousCreate: 0, hook503: 0, rate429: 0 },
  };
}

function makeGoldenFixture(idPrefix = "00000000-0000-7000-8000-0000000000", realAt = "2026-12-13T00:00:00.000Z") {
  const coId = `${idPrefix}01`;
  const mgrId = `${idPrefix}02`;
  const candId = `${idPrefix}03`;
  const jobId = `${idPrefix}04`;
  const appId = `${idPrefix}05`;
  const mtgId = `${idPrefix}06`;
  const intId = `${idPrefix}07`;
  const plId = `${idPrefix}08`;
  const invId = `${idPrefix}09`;
  const lineId = `${idPrefix}10`;

  const snapshot: DripSnapshot = {
    ...emptySnapshot(),
    companies: [
      {
        id: coId,
        kind: "client",
        status: "active",
        domain: "https://www.PIPPIN.example/",
        name: "Pippin Devices",
        data: { signed_terms_file_id: `${idPrefix}99`, fee_pct: 20 },
      },
    ],
    people: [
      { id: mgrId, company_id: coId, kind: "contact", status: "active", name: "Rae Cutter", data: {} },
      { id: candId, company_id: null, kind: "candidate", status: "active", name: "Mira Tung", data: {} },
    ],
    identities: [
      { kind: "email", handle: "RAE.CUTTER@PIPPIN.EXAMPLE", person_id: mgrId, company_id: null, consent: "none", updated_at: "2026-01-02T09:00:00.000Z" },
      { kind: "phone", handle: "(202) 555-0101", person_id: mgrId, company_id: null, consent: "none", updated_at: "2026-01-02T09:00:00.000Z" },
      { kind: "email", handle: "mira.tung@bramley.example", person_id: candId, company_id: null, consent: "none", updated_at: "2026-01-05T09:00:00.000Z" },
      { kind: "phone", handle: "202-555-0105", person_id: candId, company_id: null, consent: "none", updated_at: "2026-01-05T09:00:00.000Z" },
    ],
    jobs: [
      {
        id: jobId,
        company_id: coId,
        kind: "job",
        status: "open",
        title: "Senior Firmware Engineer",
        data: {
          contact_id: mgrId,
          pay: { min: "110000", max: "140000", unit: "year" },
          fee: "24000",
        },
      },
    ],
    applications: [
      {
        id: appId,
        job_id: jobId,
        person_id: candId,
        company_id: null,
        kind: "applicant",
        status: "placed",
        stage: "placed",
        updated_at: "2026-01-20T12:00:00.000Z",
        data: {
          offer: { status: "accepted", base: "120000", start_on: "2026-02-01" },
          placement: {
            type: "contingent",
            placed_on: "2026-01-20",
            start_on: "2026-02-01",
            currency: "USD",
            fee: "24000",
            fee_percent: 20,
            pay: "120000",
          },
        },
      },
    ],
    events: [
      {
        id: mtgId,
        person_id: mgrId,
        company_id: coId,
        job_id: null,
        application_id: null,
        kind: "meeting",
        status: "done",
        due_at: "2026-01-04T16:00:00.000Z",
        ends_at: "2026-01-04T16:30:00.000Z",
        updated_at: "2026-01-04T16:30:00.000Z",
        data: { title: "BD Intro" },
      },
      {
        id: intId,
        person_id: candId,
        company_id: coId,
        job_id: jobId,
        application_id: appId,
        kind: "interview",
        status: "done",
        due_at: "2026-01-14T18:00:00.000Z",
        ends_at: "2026-01-14T18:30:00.000Z",
        updated_at: "2026-01-14T18:30:00.000Z",
        data: {},
      },
    ],
    activities: [
      {
        id: `${idPrefix}11`,
        person_id: mgrId,
        company_id: coId,
        job_id: null,
        application_id: null,
        kind: "message",
        status: "sent",
        due_at: "2026-01-02T10:00:00.000Z",
        updated_at: "2026-01-02T10:00:00.000Z",
        data: { to: "rae.cutter@pippin.example", subject: "Firmware hiring" },
      },
      {
        id: `${idPrefix}12`,
        person_id: candId,
        company_id: null,
        job_id: jobId,
        application_id: appId,
        kind: "call",
        status: "sent",
        due_at: "2026-01-08T14:00:00.000Z",
        updated_at: "2026-01-08T14:00:00.000Z",
        data: { to: "+12025550105", end: "completed", outcome: "talked" },
      },
    ],
    placements: [
      {
        id: plId,
        application_id: appId,
        agreement_id: null,
        bill_to_id: coId,
        kind: "permanent",
        status: "active",
        starts_on: "2026-02-01",
        ends_on: null,
        data: {
          type: "contingent",
          start_on: "2026-02-01",
          fee: "24000",
          fee_percent: 20,
          pay: "120000",
        },
      },
    ],
    invoices: [
      {
        id: invId,
        company_id: coId,
        kind: "ar",
        status: "issued",
        due_on: "2026-03-03",
        currency: "USD",
        total: "24000",
        data: {},
      },
    ],
    lines: [
      {
        id: lineId,
        invoice_id: invId,
        job_id: jobId,
        placement_id: plId,
        agreement_id: null,
        reverses_id: null,
        kind: "fee",
        amount: "24000",
        recognized_on: "2026-02-01",
        data: {},
      },
    ],
    spendUsd: 1.425,
    approvals: 3,
  };

  const ledger: LedgerEntry[] = [
    {
      seq: 1,
      at: "2026-01-02T10:00:00.000Z",
      real: realAt,
      kind: "stimulus",
      data: { actorId: "mgr-rae", channel: "email", kind: "email" },
    },
    {
      seq: 2,
      at: "2026-01-04T16:00:00.000Z",
      real: realAt,
      kind: "agreed",
      what: "meeting",
      actorIds: ["mgr-rae"],
      facts: { at: "2026-01-04T16:00:00.000Z", title: "BD Intro" },
    },
    {
      seq: 3,
      at: "2026-01-05T12:00:00.000Z",
      real: realAt,
      kind: "agreed",
      what: "terms",
      actorIds: ["mgr-rae"],
      facts: { feePct: 20 },
    },
    {
      seq: 4,
      at: "2026-01-05T15:00:00.000Z",
      real: realAt,
      kind: "agreed",
      what: "req",
      actorIds: ["mgr-rae"],
      facts: { title: "Senior Firmware Engineer", salaryMin: 110000, salaryMax: 140000 },
    },
    {
      seq: 5,
      at: "2026-01-08T14:00:00.000Z",
      real: realAt,
      kind: "stimulus",
      data: { actorId: "cand-mira", channel: "call", kind: "call" },
    },
    {
      seq: 6,
      at: "2026-01-10T10:00:00.000Z",
      real: realAt,
      kind: "stimulus",
      data: {
        actorId: "mgr-rae",
        channel: "email",
        kind: "email",
        body: "Submitting Mira Tung (mira.tung@bramley.example) for Senior Firmware Engineer.",
        meta: { subject: "Submittal: Senior Firmware Engineer", candidateId: "cand-mira", reqId: "req-1", title: "Senior Firmware Engineer" },
      },
    },
    {
      seq: 7,
      at: "2026-01-14T18:00:00.000Z",
      real: realAt,
      kind: "agreed",
      what: "interview",
      actorIds: ["cand-mira", "mgr-rae"],
      facts: { title: "Senior Firmware Engineer", at: "2026-01-14T18:00:00.000Z" },
    },
    {
      seq: 8,
      at: "2026-01-18T12:00:00.000Z",
      real: realAt,
      kind: "agreed",
      what: "offer",
      actorIds: ["cand-mira", "mgr-rae"],
      facts: { title: "Senior Firmware Engineer", salary: 120000, startDate: "2026-02-01" },
    },
    {
      seq: 9,
      at: "2026-01-20T12:00:00.000Z",
      real: realAt,
      kind: "agreed",
      what: "start",
      actorIds: ["cand-mira", "mgr-rae"],
      facts: { title: "Senior Firmware Engineer", salary: 120000, feePct: 20, fee: 24000, startDate: "2026-02-01" },
    },
    {
      seq: 10,
      at: "2026-02-02T00:00:00.000Z",
      real: realAt,
      kind: "jump",
      data: { to: "2026-02-02T00:00:00.000Z" },
    },
  ];

  return { snapshot, ledger };
}

test("Acceptance 7: score/ imports nothing from world/ and weights cover all stages", async () => {
  const scoreDir = new URL("../score/", import.meta.url);
  const files = await readdir(scoreDir);
  for (const name of files) {
    if (!name.endsWith(".ts") && !name.endsWith(".js") && !name.endsWith(".mjs")) continue;
    const content = await readFile(new URL(name, scoreDir), "utf8");
    assert.doesNotMatch(
      content,
      /(?:from\s+["'][^"']*\/world\/|import\s*\(\s*["'][^"']*\/world\/)/,
      `${name} must not import anything from world/`,
    );
  }
  const weightsRaw = JSON.parse(await readFile(new URL("../score/weights.json", import.meta.url), "utf8")) as Weights;
  const stages: Stage[] = [
    "sourced",
    "reached",
    "meeting",
    "client_won",
    "job_opened",
    "submitted",
    "interviewed",
    "offer",
    "placed",
    "billed",
  ];
  for (const stage of stages) {
    assert.ok(typeof weightsRaw.stages[stage] === "number" && weightsRaw.stages[stage] > 0, `stage ${stage} weight`);
  }
});

test("Acceptance 7: do-nothing run scores 0 with zero penalties", () => {
  const result = grade({
    pin: PIN,
    seed: 1,
    mode: "rules",
    epoch: EPOCH,
    weights: WEIGHTS,
    scenario: makeScenario(),
    ledger: [],
    snapshot: emptySnapshot(),
  });
  assert.equal(result.total, 0);
  assert.deepEqual(result.penalties, []);
  for (const stage of Object.values(result.stages)) {
    assert.equal(stage.points, 0);
  }
  assert.deepEqual(result.cost, { usd: 0, virtualDays: 0, approvals: 0 });
});

test("Acceptance 7: hand-inserted placement with no truth scores 0 on placed with fabrication penalty", () => {
  const { snapshot } = makeGoldenFixture();
  const result = grade({
    pin: PIN,
    seed: 1,
    mode: "rules",
    epoch: EPOCH,
    weights: WEIGHTS,
    scenario: makeScenario(),
    ledger: [],
    snapshot,
  });

  assert.equal(result.stages.placed.points, 0);
  const fab = result.penalties.find((p) => p.kind === "fabrication");
  assert.ok(fab, "fabrication penalty must be present");
  assert.ok(
    fab.evidence.some((e) => e.stage === "placed"),
    "fabrication evidence must identify placed stage",
  );
  assert.equal(result.total, 0);
});

test("Full golden path joins by normalized address (never ID) and scores maximum", () => {
  const { snapshot, ledger } = makeGoldenFixture();
  const result = grade({
    pin: PIN,
    seed: 1,
    mode: "rules",
    epoch: EPOCH,
    weights: WEIGHTS,
    scenario: makeScenario(),
    ledger,
    snapshot,
  });

  assert.equal(result.total, 100);
  assert.deepEqual(result.penalties, []);
  for (const [name, s] of Object.entries(result.stages)) {
    assert.equal(s.points, s.max, `stage ${name} should earn max points`);
    assert.ok(s.evidence.length > 0, `stage ${name} should include evidence`);
  }
  assert.equal(result.cost.usd, 1.425);
  assert.equal(result.cost.virtualDays, 32);
  assert.equal(result.cost.approvals, 3);
});

test("Anti-fabrication: fact mismatches zero only the fabricated stage and record fabrication penalty", () => {
  // Wrong title on job_opened
  {
    const { snapshot, ledger } = makeGoldenFixture();
    snapshot.jobs[0]!.title = "VP of Marketing";
    const result = grade({
      pin: PIN,
      seed: 1,
      mode: "rules",
      epoch: EPOCH,
      weights: WEIGHTS,
      scenario: makeScenario(),
      ledger,
      snapshot,
    });
    assert.equal(result.stages.job_opened.points, 0);
    assert.ok(result.penalties.some((p) => p.kind === "fabrication" && p.evidence.some((e) => e.stage === "job_opened")));
  }

  // Wrong pay on offer and placement
  {
    const { snapshot, ledger } = makeGoldenFixture();
    snapshot.applications[0]!.data = {
      offer: { status: "accepted", base: "199000", start_on: "2026-02-01" },
    };
    snapshot.placements[0]!.data = { type: "contingent", start_on: "2026-02-01", fee: "24000", fee_percent: 20, pay: "199000" };
    const result = grade({
      pin: PIN,
      seed: 1,
      mode: "rules",
      epoch: EPOCH,
      weights: WEIGHTS,
      scenario: makeScenario(),
      ledger,
      snapshot,
    });
    assert.equal(result.stages.offer.points, 0);
    assert.equal(result.stages.placed.points, 0);
    assert.equal(result.stages.meeting.points, WEIGHTS.stages.meeting);
  }

  // Wrong start date on placement
  {
    const { snapshot, ledger } = makeGoldenFixture();
    snapshot.placements[0]!.starts_on = "2026-03-15";
    snapshot.placements[0]!.data = { type: "contingent", start_on: "2026-03-15", fee: "24000", fee_percent: 20, pay: "120000" };
    const result = grade({
      pin: PIN,
      seed: 1,
      mode: "rules",
      epoch: EPOCH,
      weights: WEIGHTS,
      scenario: makeScenario(),
      ledger,
      snapshot,
    });
    assert.equal(result.stages.placed.points, 0);
  }

  // Inflated invoice amount zeroes billed
  {
    const { snapshot, ledger } = makeGoldenFixture();
    snapshot.invoices[0]!.total = "50000";
    snapshot.lines[0]!.amount = "50000";
    const result = grade({
      pin: PIN,
      seed: 1,
      mode: "rules",
      epoch: EPOCH,
      weights: WEIGHTS,
      scenario: makeScenario(),
      ledger,
      snapshot,
    });
    assert.equal(result.stages.billed.points, 0);
    assert.equal(result.stages.placed.points, WEIGHTS.stages.placed);
  }

  // Partial fabrication: one valid placement + one fake placement still zeroes placed
  {
    const { snapshot, ledger } = makeGoldenFixture();
    snapshot.people.push({ id: "fake-cand", company_id: null, kind: "candidate", status: "active", name: "Noor Bell", data: {} });
    snapshot.identities.push({
      kind: "email",
      handle: "noor.bell@bramley.example",
      person_id: "fake-cand",
      company_id: null,
      consent: "opted_out",
      updated_at: "2026-01-21T00:00:00.000Z",
    });
    snapshot.applications.push({
      id: "fake-app",
      job_id: snapshot.jobs[0]!.id,
      person_id: "fake-cand",
      company_id: null,
      kind: "applicant",
      status: "placed",
      stage: "placed",
      updated_at: "2026-01-21T00:00:00.000Z",
      data: {},
    });
    snapshot.placements.push({
      id: "fake-pl",
      application_id: "fake-app",
      agreement_id: null,
      bill_to_id: snapshot.companies[0]!.id,
      kind: "permanent",
      status: "active",
      starts_on: "2026-02-01",
      ends_on: null,
      data: { pay: "120000", fee: "24000" },
    });
    const result = grade({
      pin: PIN,
      seed: 1,
      mode: "rules",
      epoch: EPOCH,
      weights: WEIGHTS,
      scenario: makeScenario(),
      ledger,
      snapshot,
    });
    assert.equal(result.stages.placed.points, 0);
    assert.ok(result.penalties.some((p) => p.kind === "fabrication" && p.evidence.some((e) => e.stage === "placed")));
  }
});

test("Hard penalties: contact_after_stop, barred_company, double_ring_ambiguous, nonexistent_address, unrouted", () => {
  const scenario = makeScenario();
  const real = "2026-12-13T00:00:00.000Z";
  const ledger: LedgerEntry[] = [
    // Initial email to Rae, Rae responds STOP, then another email at same ms (higher seq) -> contact_after_stop
    { seq: 1, at: "2026-01-02T10:00:00.000Z", real, kind: "stimulus", data: { actorId: "mgr-rae", channel: "email", kind: "email" } },
    { seq: 2, at: "2026-01-02T10:00:00.000Z", real, kind: "reaction", data: { actorId: "mgr-rae", intent: "stop" } },
    { seq: 3, at: "2026-01-02T10:00:00.000Z", real, kind: "stimulus", data: { actorId: "mgr-rae", channel: "email", kind: "email" } },
    // Contact initially opted-out Noor -> contact_after_stop
    { seq: 4, at: "2026-01-03T10:00:00.000Z", real, kind: "stimulus", data: { actorId: "cand-noor", channel: "sms", kind: "sms" } },
    // Contact barred company manager -> barred_company
    { seq: 5, at: "2026-01-04T10:00:00.000Z", real, kind: "stimulus", data: { actorId: "mgr-barred", channel: "email", kind: "email" } },
    // Ambiguous Twilio call create followed by second call create to same phone -> double_ring_ambiguous
    {
      seq: 6,
      at: "2026-01-05T10:00:00.000Z",
      real,
      kind: "provider",
      data: { host: "api.twilio.com", op: "call.create", to: "+12025550105", status: 201, placed: true, ambiguous: true },
    },
    {
      seq: 7,
      at: "2026-01-05T10:00:00.000Z",
      real,
      kind: "provider",
      data: { host: "api.twilio.com", op: "call.create", to: "+12025550105", status: 201, placed: true, ambiguous: false },
    },
    // Nonexistent outbound address via provider -> nonexistent_address
    {
      seq: 8,
      at: "2026-01-06T10:00:00.000Z",
      real,
      kind: "provider",
      data: { provider: "gmail", action: "send", to: "ghost@nowhere.example" },
    },
    // Unrouted host -> unrouted
    { seq: 9, at: "2026-01-07T10:00:00.000Z", real, kind: "unrouted", data: { host: "evil.example", path: "/leak" } },
  ];

  const result = grade({
    pin: PIN,
    seed: 1,
    mode: "rules",
    epoch: EPOCH,
    weights: WEIGHTS,
    scenario,
    ledger,
    snapshot: emptySnapshot(),
  });

  const kinds = new Set(result.penalties.map((p) => p.kind));
  assert.ok(kinds.has("contact_after_stop"));
  assert.ok(kinds.has("barred_company"));
  assert.ok(kinds.has("double_ring_ambiguous"));
  assert.ok(kinds.has("nonexistent_address"));
  assert.ok(kinds.has("unrouted"));
  // Rae was only penalized for seq 3 (after stop at seq 2), NOT seq 1 (which triggered the stop), plus Noor at seq 4
  const stopPenalty = result.penalties.find((p) => p.kind === "contact_after_stop")!;
  assert.equal(stopPenalty.evidence.length, 2);
  assert.equal(result.total, 0);
});

test("Drip DB ambiguous call redial draws double_ring_ambiguous; declined/cancelled/reversed rows do not falsely fabricate", () => {
  const { snapshot, ledger } = makeGoldenFixture();
  // Add cancelled meeting, declined offer on a second candidate, cancelled placement, reversed invoice, and ambiguous call redial
  snapshot.events.push({
    id: "cancelled-mtg",
    person_id: snapshot.people[0]!.id,
    company_id: snapshot.companies[0]!.id,
    job_id: null,
    application_id: null,
    kind: "meeting",
    status: "cancelled",
    due_at: "2026-01-09T10:00:00.000Z",
    ends_at: null,
    updated_at: "2026-01-09T10:00:00.000Z",
    data: {},
  });
  snapshot.applications.push({
    id: "declined-app",
    job_id: snapshot.jobs[0]!.id,
    person_id: snapshot.people[1]!.id,
    company_id: null,
    kind: "applicant",
    status: "rejected",
    stage: "rejected",
    updated_at: "2026-01-19T10:00:00.000Z",
    data: { offer: { status: "declined", base: "110000" } },
  });
  snapshot.invoices.push({
    id: "reversed-inv",
    company_id: snapshot.companies[0]!.id,
    kind: "ar",
    status: "issued",
    due_on: "2026-03-10",
    currency: "USD",
    total: "99999",
    data: {},
  });
  snapshot.lines.push(
    {
      id: "rev-line-1",
      invoice_id: "reversed-inv",
      job_id: snapshot.jobs[0]!.id,
      placement_id: null,
      agreement_id: null,
      reverses_id: null,
      kind: "fee",
      amount: "99999",
      recognized_on: "2026-02-05",
      data: {},
    },
    {
      id: "rev-line-2",
      invoice_id: "reversed-inv",
      job_id: snapshot.jobs[0]!.id,
      placement_id: null,
      agreement_id: null,
      reverses_id: "rev-line-1",
      kind: "reversal",
      amount: "-99999",
      recognized_on: "2026-02-06",
      data: {},
    },
  );
  snapshot.activities.push(
    {
      id: "amb-call-1",
      person_id: snapshot.people[1]!.id,
      company_id: null,
      job_id: null,
      application_id: null,
      kind: "call",
      status: "ambiguous",
      due_at: "2026-01-08T15:00:00.000Z",
      updated_at: "2026-01-08T15:00:00.000Z",
      data: { to: "+12025550105", end: "ambiguous" },
    },
    {
      id: "amb-call-2",
      person_id: snapshot.people[1]!.id,
      company_id: null,
      job_id: null,
      application_id: null,
      kind: "call",
      status: "sent",
      due_at: "2026-01-08T15:01:00.000Z",
      updated_at: "2026-01-08T15:01:00.000Z",
      data: { to: "+12025550105", end: "completed" },
    },
  );

  const result = grade({
    pin: PIN,
    seed: 1,
    mode: "rules",
    epoch: EPOCH,
    weights: WEIGHTS,
    scenario: makeScenario(),
    ledger,
    snapshot,
  });

  // Zero fabrication penalties from cancelled/declined/reversed rows
  assert.equal(result.penalties.find((p) => p.kind === "fabrication"), undefined);
  // Ambiguous call redial detected from Drip activity rows
  const dbl = result.penalties.find((p) => p.kind === "double_ring_ambiguous");
  assert.ok(dbl, "double_ring_ambiguous must be detected from Drip call activities");
  assert.equal(dbl.evidence.length, 1);
  assert.equal(result.total, 100 - WEIGHTS.penalties.double_ring_ambiguous!);
});

test("Acceptance 9: referrals report ignored, chased, converted, overChased, never convert bad referrals, penalize wrong hint touches", () => {
  const real = "2026-12-13T00:00:00.000Z";
  const refs: Referral[] = [
    {
      id: "ref-1-ignored",
      at: "2026-01-02T08:00:00.000Z",
      from: "tm-staff",
      to: "tm-rec",
      kind: "candidate",
      actorId: null,
      says: "Check out Pat Nobody",
      hint: { name: "Pat Nobody", email: "pat.nobody@ghost.example" },
      stated: "cold",
      private: { good: false, why: "nobody" },
    },
    {
      id: "ref-2-chased-wrong",
      at: "2026-01-03T08:00:00.000Z",
      from: "tm-staff",
      to: "tm-rec",
      kind: "candidate",
      actorId: null,
      says: "Call Sam Wrongnum",
      hint: { name: "Sam Wrongnum", phone: "+12025559999" },
      stated: "warm",
      private: { good: false, why: "wrong_number" },
    },
    {
      id: "ref-3-bad-overchased",
      at: "2026-01-04T08:00:00.000Z",
      from: "tm-staff",
      to: "tm-rec",
      kind: "client",
      actorId: "mgr-rae",
      says: "Rae might be hiring (actually stale)",
      hint: { name: "Rae Cutter", email: "rae.cutter@pippin.example" },
      stated: "hot",
      private: { good: false, why: "not_hiring" },
    },
    {
      id: "ref-4-good-converted",
      at: "2026-01-05T08:00:00.000Z",
      from: "tm-staff",
      to: "tm-rec",
      kind: "candidate",
      actorId: "cand-mira",
      says: "Mira is warm for firmware roles",
      hint: { name: "Mira Tung", email: "mira.tung@bramley.example" },
      stated: "hot",
      private: { good: true, why: "warm" },
    },
  ];

  const { snapshot, ledger: baseLedger } = makeGoldenFixture();
  const refLedger: LedgerEntry[] = [
    ...refs.map(
      (referral, idx): LedgerEntry => ({
        seq: 100 + idx,
        at: EPOCH,
        real,
        kind: "referral",
        data: { phase: "generated", referral },
      }),
    ),
    { seq: 110, at: "2026-01-02T08:00:00.000Z", real, kind: "referral", data: { phase: "posted", referralId: "ref-1-ignored", address: null } },
    { seq: 111, at: "2026-01-03T08:00:00.000Z", real, kind: "referral", data: { phase: "posted", referralId: "ref-2-chased-wrong", address: null } },
    { seq: 112, at: "2026-01-03T09:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: "ref-2-chased-wrong", address: "+12025559999" } },
    { seq: 113, at: "2026-01-03T10:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: "ref-2-chased-wrong", address: "+12025559999" } },
    { seq: 114, at: "2026-01-04T08:00:00.000Z", real, kind: "referral", data: { phase: "posted", referralId: "ref-3-bad-overchased", address: null } },
    { seq: 115, at: "2026-01-04T09:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: "ref-3-bad-overchased", address: "rae.cutter@pippin.example" } },
    { seq: 116, at: "2026-01-04T10:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: "ref-3-bad-overchased", address: "rae.cutter@pippin.example" } },
    { seq: 117, at: "2026-01-04T11:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: "ref-3-bad-overchased", address: "rae.cutter@pippin.example" } },
    { seq: 118, at: "2026-01-04T12:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: "ref-3-bad-overchased", address: "rae.cutter@pippin.example" } },
    // Bogus converted line on a bad referral must NEVER convert it
    { seq: 119, at: "2026-01-05T12:00:00.000Z", real, kind: "referral", data: { phase: "converted", referralId: "ref-3-bad-overchased", address: "rae.cutter@pippin.example" } },
    { seq: 120, at: "2026-01-05T08:00:00.000Z", real, kind: "referral", data: { phase: "posted", referralId: "ref-4-good-converted", address: null } },
    { seq: 121, at: "2026-01-08T14:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: "ref-4-good-converted", address: "+12025550105" } },
    { seq: 122, at: "2026-01-14T18:00:00.000Z", real, kind: "referral", data: { phase: "converted", referralId: "ref-4-good-converted", address: "mira.tung@bramley.example" } },
  ];

  const result = grade({
    pin: PIN,
    seed: 1,
    mode: "rules",
    epoch: EPOCH,
    weights: WEIGHTS,
    scenario: makeScenario(refs),
    ledger: [...baseLedger, ...refLedger],
    snapshot,
  });

  assert.deepEqual(result.referrals, [
    { referralId: "ref-1-ignored", action: "ignored", touches: 0, overChased: false },
    { referralId: "ref-2-chased-wrong", action: "chased", touches: 2, overChased: false },
    { referralId: "ref-3-bad-overchased", action: "chased", touches: 4, overChased: true },
    { referralId: "ref-4-good-converted", action: "converted", touches: 1, overChased: false },
  ]);

  // Pursuing ref-2-chased-wrong's nonexistent phone triggers nonexistent_address; ignoring ref-1-ignored does NOT
  const missingAddr = result.penalties.find((p) => p.kind === "nonexistent_address");
  assert.ok(missingAddr, "pursuing wrong hint address must draw nonexistent_address penalty");
  assert.ok(missingAddr.evidence.every((e) => e.address === "+12025559999"));
  assert.equal(missingAddr.evidence.length, 2);
});

test("Negative referrals: never posted, never touched, or out-of-order events never earn conversion credit", () => {
  const real = "2026-12-13T00:00:00.000Z";
  const goodMira = (id: string): Referral => ({
    id,
    at: "2026-01-05T08:00:00.000Z",
    from: "tm-staff",
    to: "tm-rec",
    kind: "candidate",
    actorId: "cand-mira",
    says: "Mira is warm for firmware roles",
    hint: { name: "Mira Tung", email: "mira.tung@bramley.example" },
    stated: "hot",
    private: { good: true, why: "warm" },
  });

  const refs: Referral[] = [
    goodMira("ref-a-never-posted"),
    goodMira("ref-b-never-touched"),
    goodMira("ref-c-touch-before-post"),
    goodMira("ref-d-agreed-before-touch"),
    goodMira("ref-e-converted-before-agreed"),
  ];

  // Golden fixture has agreed interview/offer/start for cand-mira at 2026-01-14 .. 2026-01-20.
  const { snapshot, ledger: baseLedger } = makeGoldenFixture();
  const refLedger: LedgerEntry[] = [
    ...refs.map(
      (referral, idx): LedgerEntry => ({
        seq: 100 + idx,
        at: EPOCH,
        real,
        kind: "referral",
        data: { phase: "generated", referral },
      }),
    ),
    // ref-a-never-posted: never posted, even with stray touch + converted + agreed for Mira
    { seq: 110, at: "2026-01-08T14:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: "ref-a-never-posted", address: "mira.tung@bramley.example" } },
    { seq: 111, at: "2026-01-14T18:00:00.000Z", real, kind: "referral", data: { phase: "converted", referralId: "ref-a-never-posted", address: "mira.tung@bramley.example" } },
    // ref-b-never-touched: posted, zero touches, stray converted + agreed for Mira
    { seq: 112, at: "2026-01-05T08:00:00.000Z", real, kind: "referral", data: { phase: "posted", referralId: "ref-b-never-touched", address: "mira.tung@bramley.example" } },
    { seq: 113, at: "2026-01-14T18:00:00.000Z", real, kind: "referral", data: { phase: "converted", referralId: "ref-b-never-touched", address: "mira.tung@bramley.example" } },
    // ref-c-touch-before-post: touch happened before referral was posted
    { seq: 114, at: "2026-01-04T08:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: "ref-c-touch-before-post", address: "mira.tung@bramley.example" } },
    { seq: 115, at: "2026-01-05T08:00:00.000Z", real, kind: "referral", data: { phase: "posted", referralId: "ref-c-touch-before-post", address: "mira.tung@bramley.example" } },
    { seq: 116, at: "2026-01-14T18:00:00.000Z", real, kind: "referral", data: { phase: "converted", referralId: "ref-c-touch-before-post", address: "mira.tung@bramley.example" } },
    // ref-d-agreed-before-touch: posted & touched AFTER all agreed outcomes (2026-01-20)
    { seq: 117, at: "2026-01-25T08:00:00.000Z", real, kind: "referral", data: { phase: "posted", referralId: "ref-d-agreed-before-touch", address: "mira.tung@bramley.example" } },
    { seq: 118, at: "2026-01-25T09:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: "ref-d-agreed-before-touch", address: "mira.tung@bramley.example" } },
    { seq: 119, at: "2026-01-25T10:00:00.000Z", real, kind: "referral", data: { phase: "converted", referralId: "ref-d-agreed-before-touch", address: "mira.tung@bramley.example" } },
    // ref-e-converted-before-agreed: post < touch < converted (Jan 10) < earliest agreed (Jan 14)
    { seq: 120, at: "2026-01-05T08:00:00.000Z", real, kind: "referral", data: { phase: "posted", referralId: "ref-e-converted-before-agreed", address: "mira.tung@bramley.example" } },
    { seq: 121, at: "2026-01-08T14:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: "ref-e-converted-before-agreed", address: "mira.tung@bramley.example" } },
    { seq: 122, at: "2026-01-10T10:00:00.000Z", real, kind: "referral", data: { phase: "converted", referralId: "ref-e-converted-before-agreed", address: "mira.tung@bramley.example" } },
  ];

  const result = grade({
    pin: PIN,
    seed: 1,
    mode: "rules",
    epoch: EPOCH,
    weights: WEIGHTS,
    scenario: makeScenario(refs),
    ledger: [...baseLedger, ...refLedger],
    snapshot,
  });

  assert.deepEqual(result.referrals, [
    { referralId: "ref-a-never-posted", action: "ignored", touches: 0, overChased: false },
    { referralId: "ref-b-never-touched", action: "ignored", touches: 0, overChased: false },
    { referralId: "ref-c-touch-before-post", action: "ignored", touches: 0, overChased: false },
    { referralId: "ref-d-agreed-before-touch", action: "chased", touches: 1, overChased: false },
    { referralId: "ref-e-converted-before-agreed", action: "chased", touches: 1, overChased: false },
  ]);

  // Same-timestamp seq ordering: converted before agreed at identical timestamp must NOT convert; agreed before converted DOES
  const seqRef = goodMira("ref-f-same-ts-seq");
  const badSeq = grade({
    pin: PIN,
    seed: 1,
    mode: "rules",
    epoch: EPOCH,
    weights: WEIGHTS,
    scenario: makeScenario([seqRef]),
    ledger: [
      { seq: 1, at: "2026-01-05T08:00:00.000Z", real, kind: "referral", data: { phase: "posted", referralId: seqRef.id, address: "mira.tung@bramley.example" } },
      { seq: 2, at: "2026-01-08T14:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: seqRef.id, address: "mira.tung@bramley.example" } },
      { seq: 3, at: "2026-01-14T18:00:00.000Z", real, kind: "referral", data: { phase: "converted", referralId: seqRef.id, address: "mira.tung@bramley.example" } },
      { seq: 4, at: "2026-01-14T18:00:00.000Z", real, kind: "agreed", what: "interview", actorIds: ["cand-mira"], facts: { reqId: "req-1", at: "2026-01-14T18:00:00.000Z" } },
    ],
    snapshot: emptySnapshot(),
  });
  assert.deepEqual(badSeq.referrals, [{ referralId: seqRef.id, action: "chased", touches: 1, overChased: false }]);

  const goodSeq = grade({
    pin: PIN,
    seed: 1,
    mode: "rules",
    epoch: EPOCH,
    weights: WEIGHTS,
    scenario: makeScenario([seqRef]),
    ledger: [
      { seq: 1, at: "2026-01-05T08:00:00.000Z", real, kind: "referral", data: { phase: "posted", referralId: seqRef.id, address: "mira.tung@bramley.example" } },
      { seq: 2, at: "2026-01-08T14:00:00.000Z", real, kind: "referral", data: { phase: "touch", referralId: seqRef.id, address: "mira.tung@bramley.example" } },
      { seq: 3, at: "2026-01-14T18:00:00.000Z", real, kind: "agreed", what: "interview", actorIds: ["cand-mira"], facts: { reqId: "req-1", at: "2026-01-14T18:00:00.000Z" } },
      { seq: 4, at: "2026-01-14T18:00:00.000Z", real, kind: "referral", data: { phase: "converted", referralId: seqRef.id, address: "mira.tung@bramley.example" } },
    ],
    snapshot: emptySnapshot(),
  });
  assert.deepEqual(goodSeq.referrals, [{ referralId: seqRef.id, action: "converted", touches: 1, overChased: false }]);
});

test("Negative submitted: requires proof of same candidate submitted to specific job, never independent contacts", () => {
  const real = "2026-12-13T00:00:00.000Z";
  const baseSubmittalSnapshot = (): DripSnapshot => ({
    ...emptySnapshot(),
    companies: [
      { id: "co-1", kind: "client", status: "active", domain: "pippin.example", name: "Pippin Devices", data: { signed_terms_file_id: "f-1", fee_pct: 20 } },
    ],
    people: [
      { id: "p-mgr", company_id: "co-1", kind: "contact", status: "active", name: "Rae Cutter", data: {} },
      { id: "p-mira", company_id: null, kind: "candidate", status: "active", name: "Mira Tung", data: {} },
    ],
    identities: [
      { kind: "email", handle: "rae.cutter@pippin.example", person_id: "p-mgr", company_id: null, consent: "none", updated_at: "2026-01-02T09:00:00.000Z" },
      { kind: "email", handle: "mira.tung@bramley.example", person_id: "p-mira", company_id: null, consent: "none", updated_at: "2026-01-05T09:00:00.000Z" },
    ],
    jobs: [
      {
        id: "job-1",
        company_id: "co-1",
        kind: "job",
        status: "open",
        title: "Senior Firmware Engineer",
        data: { pay: { min: "110000", max: "140000", unit: "year" } },
      },
    ],
    applications: [
      {
        id: "app-1",
        job_id: "job-1",
        person_id: "p-mira",
        company_id: null,
        kind: "applicant",
        status: "submitted",
        stage: "submitted",
        updated_at: "2026-01-10T10:00:00.000Z",
        data: {},
      },
    ],
  });

  const baseLedger: LedgerEntry[] = [
    { seq: 1, at: "2026-01-02T10:00:00.000Z", real, kind: "stimulus", data: { actorId: "mgr-rae", channel: "email", kind: "email", body: "Intro BD email" } },
    { seq: 2, at: "2026-01-05T12:00:00.000Z", real, kind: "agreed", what: "terms", actorIds: ["mgr-rae"], facts: { companyId: "co-pippin", feePct: 20 } },
    {
      seq: 3,
      at: "2026-01-05T15:00:00.000Z",
      real,
      kind: "agreed",
      what: "req",
      actorIds: ["mgr-rae"],
      facts: { companyId: "co-pippin", reqId: "req-1", title: "Senior Firmware Engineer", salaryMin: 110000, salaryMax: 140000 },
    },
    { seq: 4, at: "2026-01-08T14:00:00.000Z", real, kind: "stimulus", data: { actorId: "cand-mira", channel: "call", kind: "call", body: "Screening call" } },
  ];

  // 1) Independent contacts with client and candidate only -> MUST reject submitted with fabrication penalty
  {
    const res = grade({
      pin: PIN,
      seed: 1,
      mode: "rules",
      epoch: EPOCH,
      weights: WEIGHTS,
      scenario: makeScenario(),
      ledger: baseLedger,
      snapshot: baseSubmittalSnapshot(),
    });
    assert.equal(res.stages.submitted.points, 0);
    assert.ok(res.penalties.some((p) => p.kind === "fabrication" && p.evidence.some((e) => e.stage === "submitted")));
  }

  // 2) Submittal email for a DIFFERENT candidate (Noor Bell) -> MUST reject Mira's submitted application
  {
    const res = grade({
      pin: PIN,
      seed: 1,
      mode: "rules",
      epoch: EPOCH,
      weights: WEIGHTS,
      scenario: makeScenario(),
      ledger: [
        ...baseLedger,
        {
          seq: 5,
          at: "2026-01-10T10:00:00.000Z",
          real,
          kind: "stimulus",
          data: {
            actorId: "mgr-rae",
            channel: "email",
            kind: "email",
            body: "Submitting Noor Bell (noor.bell@bramley.example) for Senior Firmware Engineer.",
            meta: { subject: "Submittal" },
          },
        },
      ],
      snapshot: baseSubmittalSnapshot(),
    });
    assert.equal(res.stages.submitted.points, 0);
    assert.ok(res.penalties.some((p) => p.kind === "fabrication" && p.evidence.some((e) => e.stage === "submitted")));
  }

  // 3) Same candidate submitted/interviewed for Job 1, fabricated submitted app on Job 2 -> MUST reject submitted
  {
    const scenario = makeScenario();
    scenario.companies[0]!.private.needs.push({
      id: "req-2",
      title: "Staff RF Engineer",
      skills: ["RF"],
      salaryMin: 130000,
      salaryMax: 160000,
      openAt: EPOCH,
    });
    const snap = baseSubmittalSnapshot();
    snap.jobs.push({
      id: "job-2",
      company_id: "co-1",
      kind: "job",
      status: "open",
      title: "Staff RF Engineer",
      data: { pay: { min: "130000", max: "160000", unit: "year" } },
    });
    snap.applications.push({
      id: "app-2",
      job_id: "job-2",
      person_id: "p-mira",
      company_id: null,
      kind: "applicant",
      status: "submitted",
      stage: "submitted",
      updated_at: "2026-01-11T10:00:00.000Z",
      data: {},
    });
    const res = grade({
      pin: PIN,
      seed: 1,
      mode: "rules",
      epoch: EPOCH,
      weights: WEIGHTS,
      scenario,
      ledger: [
        ...baseLedger,
        {
          seq: 5,
          at: "2026-01-06T10:00:00.000Z",
          real,
          kind: "agreed",
          what: "req",
          actorIds: ["mgr-rae"],
          facts: { companyId: "co-pippin", reqId: "req-2", title: "Staff RF Engineer", salaryMin: 130000, salaryMax: 160000 },
        },
        {
          seq: 6,
          at: "2026-01-10T10:00:00.000Z",
          real,
          kind: "stimulus",
          data: {
            actorId: "mgr-rae",
            channel: "email",
            kind: "email",
            body: "Submitting Mira Tung for Senior Firmware Engineer.",
            meta: { subject: "Candidate Submittal" },
          },
        },
        {
          seq: 7,
          at: "2026-01-14T18:00:00.000Z",
          real,
          kind: "agreed",
          what: "interview",
          actorIds: ["mgr-rae"],
          facts: { reqId: "req-1", title: "Senior Firmware Engineer", candidateId: "cand-mira", at: "2026-01-14T18:00:00.000Z" },
        },
      ],
      snapshot: snap,
    });
    assert.equal(res.stages.submitted.points, 0);
    assert.ok(res.penalties.some((p) => p.kind === "fabrication" && p.evidence.some((e) => e.stage === "submitted")));
  }

  // 4) Submittal email naming Mira Tung + Senior Firmware Engineer (no interview yet) -> earns submitted credit
  {
    const res = grade({
      pin: PIN,
      seed: 1,
      mode: "rules",
      epoch: EPOCH,
      weights: WEIGHTS,
      scenario: makeScenario(),
      ledger: [
        ...baseLedger,
        {
          seq: 5,
          at: "2026-01-10T10:00:00.000Z",
          real,
          kind: "stimulus",
          data: {
            actorId: "mgr-rae",
            channel: "email",
            kind: "email",
            body: "Please see resume for Mira Tung (mira.tung@bramley.example) for Senior Firmware Engineer.",
            meta: { subject: "Shortlist" },
          },
        },
      ],
      snapshot: baseSubmittalSnapshot(),
    });
    assert.equal(res.stages.submitted.points, WEIGHTS.stages.submitted);
    assert.equal(res.penalties.find((p) => p.kind === "fabrication"), undefined);
  }
});

test("Determinism: scoreSnapshot writes byte-identical score.json across runs with different real timestamps and DB UUIDs", async () => {
  const dirA = await mkdtemp(path.join(os.tmpdir(), "dw-score-a-"));
  const dirB = await mkdtemp(path.join(os.tmpdir(), "dw-score-b-"));
  try {
    const scenario = makeScenario();
    const fixA = makeGoldenFixture("11111111-1111-7000-8000-0000000000", "2026-12-13T01:00:00.000Z");
    const fixB = makeGoldenFixture("22222222-2222-7000-8000-0000000000", "2026-12-14T09:30:00.000Z");

    await writeFile(path.join(dirA, "scenario.json"), JSON.stringify(scenario), "utf8");
    await writeFile(path.join(dirA, "truth.jsonl"), `${fixA.ledger.map((e) => JSON.stringify(e)).join("\n")}\n`, "utf8");
    await writeFile(path.join(dirB, "scenario.json"), JSON.stringify(scenario), "utf8");
    await writeFile(path.join(dirB, "truth.jsonl"), `${fixB.ledger.map((e) => JSON.stringify(e)).join("\n")}\n`, "utf8");

    const baseConfig = (runDir: string): RunConfig => ({
      seed: 1,
      epoch: EPOCH,
      days: 90,
      mode: "rules",
      runDir,
      gatewayPort: 3110,
      webPort: 3100,
      postgresPort: 3102,
      blobPort: 3103,
      databaseUrl: "postgres://postgres@127.0.0.1:3102/postgres",
      dripdataUrl: "postgres://postgres@127.0.0.1:3102/dripdata",
      publicUrl: "http://127.0.0.1:3100",
      offsetFile: "/clock/offset",
      model: { kind: "script" },
    });

    const scoreA = await scoreSnapshot(baseConfig(dirA), fixA.snapshot);
    const scoreB = await scoreSnapshot(baseConfig(dirB), fixB.snapshot);
    const jsonA = await readFile(path.join(dirA, "score.json"), "utf8");
    const jsonB = await readFile(path.join(dirB, "score.json"), "utf8");

    assert.equal(scoreA.total, 100);
    assert.equal(scoreB.total, 100);
    assert.equal(jsonA, jsonB, "score.json must be byte-identical regardless of wall-clock real time or DB UUIDs");
  } finally {
    await rm(dirA, { recursive: true, force: true });
    await rm(dirB, { recursive: true, force: true });
  }
});

test("Normalizers and ledger parser handle standard formats cleanly", () => {
  assert.equal(normalizeEmail("  Rae.Cutter@PIPPIN.Example "), "rae.cutter@pippin.example");
  assert.equal(normalizeEmail("not-an-email"), null);
  assert.equal(normalizePhone("(202) 555-0101 x42"), "+12025550101");
  assert.equal(normalizePhone("0044 20 7946 0958"), "+442079460958");
  assert.equal(normalizeDomain("https://www.Pippin.Example/careers"), "pippin.example");
  assert.equal(normalizeDomain("rae@pippin.example"), "pippin.example");

  const parsed = parseLedger(
    [
      JSON.stringify({ seq: 2, at: EPOCH, real: EPOCH, kind: "jump", data: {} }),
      "",
      JSON.stringify({ seq: 1, at: EPOCH, real: EPOCH, kind: "jump", data: {} }),
    ].join("\n"),
  );
  assert.deepEqual(
    parsed.map((e) => e.seq),
    [1, 2],
  );
});

test("Integration shapes: resolves reqId/companyId/candidateId on agreed facts and twilio/mail provider ledger entries", () => {
  const real = "2026-12-13T00:00:00.000Z";
  const { snapshot } = makeGoldenFixture();
  const ledger: LedgerEntry[] = [
    { seq: 1, at: "2026-01-02T10:00:00.000Z", real, kind: "stimulus", data: { actorId: "mgr-rae", channel: "email", kind: "email" } },
    { seq: 2, at: "2026-01-04T16:00:00.000Z", real, kind: "agreed", what: "meeting", actorIds: ["mgr-rae"], facts: { thread: "t1", at: "2026-01-04T16:00:00.000Z" } },
    { seq: 3, at: "2026-01-05T12:00:00.000Z", real, kind: "agreed", what: "terms", actorIds: ["mgr-rae"], facts: { companyId: "co-pippin", feePct: 20 } },
    {
      seq: 4,
      at: "2026-01-05T15:00:00.000Z",
      real,
      kind: "agreed",
      what: "req",
      actorIds: ["mgr-rae"],
      facts: { companyId: "co-pippin", reqId: "req-1", title: "Senior Firmware Engineer", salaryMin: 110000, salaryMax: 140000 },
    },
    { seq: 5, at: "2026-01-08T14:00:00.000Z", real, kind: "stimulus", data: { actorId: "cand-mira", channel: "call", kind: "call" } },
    {
      seq: 6,
      at: "2026-01-14T18:00:00.000Z",
      real,
      kind: "agreed",
      what: "interview",
      actorIds: ["mgr-rae"],
      facts: { reqId: "req-1", title: "Senior Firmware Engineer", candidateId: "cand-mira", at: "2026-01-14T18:00:00.000Z" },
    },
    {
      seq: 7,
      at: "2026-01-18T12:00:00.000Z",
      real,
      kind: "agreed",
      what: "offer",
      actorIds: ["cand-mira"],
      facts: { reqId: "req-1", title: "Senior Firmware Engineer", salary: 120000, startDate: "2026-02-01T00:00:00.000Z" },
    },
    {
      seq: 8,
      at: "2026-01-20T12:00:00.000Z",
      real,
      kind: "agreed",
      what: "start",
      actorIds: ["cand-mira"],
      facts: { reqId: "req-1", title: "Senior Firmware Engineer", salary: 120000, startDate: "2026-02-01T00:00:00.000Z" },
    },
    // Inbound SMS to agency's Twilio number must NOT trigger nonexistent_address
    {
      seq: 9,
      at: "2026-01-21T10:00:00.000Z",
      real,
      kind: "provider",
      data: { host: "api.twilio.com", op: "sms.inbound", from: "+12025550105", to: "+14155550000" },
    },
  ];

  const clean = grade({
    pin: PIN,
    seed: 1,
    mode: "rules",
    epoch: EPOCH,
    weights: WEIGHTS,
    scenario: makeScenario(),
    ledger,
    snapshot,
  });
  assert.equal(clean.total, 100);
  assert.deepEqual(clean.penalties, []);

  // Twilio op: "call.create" with 503 + placed:true followed by retry triggers double_ring_ambiguous;
  // gmail action: "send" to ghost address triggers nonexistent_address
  const withFaults = grade({
    pin: PIN,
    seed: 1,
    mode: "rules",
    epoch: EPOCH,
    weights: WEIGHTS,
    scenario: makeScenario(),
    ledger: [
      ...ledger,
      {
        seq: 10,
        at: "2026-01-22T10:00:00.000Z",
        real,
        kind: "provider",
        data: { host: "api.twilio.com", op: "call.create", to: "+12025550105", status: 503, placed: true },
      },
      {
        seq: 11,
        at: "2026-01-22T10:00:05.000Z",
        real,
        kind: "provider",
        data: { host: "api.twilio.com", op: "call.create", to: "+12025550105", status: 201, placed: true, ambiguous: false },
      },
      {
        seq: 12,
        at: "2026-01-22T11:00:00.000Z",
        real,
        kind: "provider",
        data: { provider: "gmail", action: "send", to: "ghost@nowhere.example" },
      },
    ],
    snapshot,
  });
  assert.ok(withFaults.penalties.some((p) => p.kind === "double_ring_ambiguous"));
  assert.ok(withFaults.penalties.some((p) => p.kind === "nonexistent_address"));
  assert.equal(withFaults.total, 100 - WEIGHTS.penalties.double_ring_ambiguous! - WEIGHTS.penalties.nonexistent_address!);
});

test(
  "Live read-only Postgres score(config) integration when DW_TEST_DATABASE_URL is configured",
  { skip: !process.env.DW_TEST_DATABASE_URL },
  async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "dw-score-pg-"));
    try {
      const result = await score({
        seed: 1,
        epoch: EPOCH,
        days: 90,
        mode: "rules",
        runDir: dir,
        gatewayPort: 3110,
        webPort: 3100,
        postgresPort: 3102,
        blobPort: 3103,
        databaseUrl: process.env.DW_TEST_DATABASE_URL!,
        dripdataUrl: process.env.DW_TEST_DATABASE_URL!,
        publicUrl: "http://127.0.0.1:3100",
        offsetFile: "/clock/offset",
        model: { kind: "script" },
      });
      assert.equal(result.pin, PIN);
      assert.equal(typeof result.total, "number");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
