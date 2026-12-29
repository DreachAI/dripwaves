import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { test } from "vitest";
import { whoOf } from "@drip/base/account";
import { csvText, digest, MODEL_KEYS, RIVER_MODEL } from "@drip/base/contract";
import { id } from "@drip/base/id";
import { planned, type LinkOp, type Op, type Plan, type Verdict } from "@drip/base/op";
import { SESSION } from "@drip/base/pool";
import { workerLane } from "@drip/base/question";
import { seal } from "@drip/base/secret";
import { set as setSetting } from "@drip/platform/server";
import { blobStorage, CAST, STEVE, STEVE_ID, TIM_ID, vault, vaultEnv, wordOf, type World } from "@drip/base/testkit/world";
import * as ats from "@drip/ats/routes";
import * as backoffice from "@drip/backoffice/routes";
import { PAYROLL_OPENING_HEADER } from "@drip/backoffice/contract";
import * as messaging from "@drip/messaging/routes";
import * as fixtures from "../../../backoffice/test/world.ts";
import { catalog } from "../../settings.ts";
import { wired } from "../world.ts";
import { effects, trackEffects } from "./effects.ts";
import { gaps, type Gap } from "./gaps.ts";
import { attacks } from "./attacks.ts";
import { guards } from "./guards.ts";
import { ALWAYS, branch, MANDATORY, swarm, WANTED, transitionToLivenessMode, type Milestone } from "./danger-room.ts";
import * as O from "./oracle.ts";
import { AI_REVIEW, ao, bo, fixed, MOCK_EMPLOYER_TAX, MOCK_TAX, must, opKey, ProductFault, sorted } from "./support.ts";
import { decode, type Act, type Job, type Run, type Workload } from "./workload.ts";

const clocked = { latitude: 40, longitude: -75, accuracy_m: 5 };
const TAX = "POST /payroll/v2/paychecks-batch";
const CALL_OFF = "I can't make it to my shift today.";
const vertexIds = JSON.parse(fixtures.VAULT["vertex-identifiers"]);
const RECRUITERS = { steve: STEVE_ID, tim: TIM_ID } as const;
/** The bank every fixture worker starts with. */
const ROUTING = "021000021";
const sutaTaxIdByState = { ...vertexIds.sutaTaxIdByState, AK: "403", NV: "403", WA: "403" };
const payrollVault = vault({
  ...fixtures.VAULT, [MODEL_KEYS.river]: "fixture-key", "kanmon-api-key": "fixture-key", "vertex-identifiers": JSON.stringify({
    ...vertexIds, sutaTaxIdByState,
  }),
});
const SETTINGS = {
  receivable_account: "AR", revenue_account: "Revenue", tax_account: "Tax", cash_account: "Cash",
  placement_fees_account: "Placement fees",
  msp_fee_account: "MSP fees", bad_debt_account: "Bad debt", vendor_cost_account: "Vendor cost", payable_account: "AP",
  wages_account: "Wages", contractor_account: "Contractors", reimbursements_account: "Reimbursements",
  employer_tax_account: "Employer tax", payroll_taxes_account: "Payroll tax", deductions_account: "Deductions", net_pay_account: "Net pay",
};
/** The product's own test sites, plus the two western states it has none for. */
const SITES = {
  ...Object.fromEntries(Object.entries(fixtures.SITES).map(([state, site]) => [state.toUpperCase(), site])),
  OR: { address: { line1: "1120 SW 5th Ave", line2: null, city: "Portland", state: "OR", zip: "97204" } },
  WA: { address: { line1: "600 4th Ave", line2: null, city: "Seattle", state: "WA", zip: "98104" } },
} as unknown as Record<Job["state"], fixtures.Site>;
const ALBANY = {
  address: { ...SITES.NY.address, line1: "1 State St", city: "Albany", zip: "12207" },
  geocode: { geocode: "330010010", school_district: null },
};
const live = Object.entries({ ats, backoffice }).flatMap(([module, bundle]) =>
  O.routeGroups.flatMap((group) => Object.keys(bundle[group as keyof typeof bundle] ?? {}).map((name) => O.capability(module, group, name))),
);
const priorities: O.Coverage[] = ["NOT_RUN", "NOT_IMPLEMENTED", "MOCKED (not proven)", "EXERCISED_ONLY", "EXPECTED_REFUSAL", "PROVEN", "FAIL"];
export type Link = { id: string; hash: string; workspaceId?: string };
const dateIn = (date: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", {
  timeZone, year: "numeric", month: "2-digit", day: "2-digit",
}).format(date);
function totals<K>(map: Map<K, bigint>, key: K, amount: bigint) { map.set(key, (map.get(key) ?? 0n) + amount); }
function addTo<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const rows = map.get(key);
  if (rows) rows.push(value);
  else map.set(key, [value]);
}
const actInvariant: Record<Act["kind"], O.Invariant> = {
  record: "I6", "csv-hours": "I6", "reject-hours": "I10", punch: "I6", approve: "I6", question: "I6",
  attendance: "I13", "call-off": "I13", separate: "I12", opening: "I12",
  "same-number": "I5", "ach-retry": "I9", "bank-wait": "I9", "ach-return-again": "I9", "new-bank": "I9", commissions: "I2",
  "opening-release": "I12", "opening-compare": "I12", "opening-review": "I12", "opening-correct": "I12", "opening-tax": "I12",
  "compare-payroll": "I5", "end-early": "I13", "new-hire": "I13", aca: "I13", eeo: "I13", "i9-copy": "I13", injury: "I13",
  unemployment: "I12", finance: "I2",
  "refuse-roles": "I14", "refuse-workspace": "I14", "refuse-links": "I14", "refuse-state": "I10", "refuse-frequency": "I12",
  "sick-adjust": "I6", "unpaid-leave": "I6", "give-back": "I5", convert: "I2", "no-meal-offer": "I1", report: "I8", "release-billing": "I2",
  w4: "I5", i9: "I13", "job-premium": "I1", rate: "I1", "move-site": "I2",
  bill: "I2", credit: "I3", fee: "I2", receipt: "I4", "undo-receipt": "I4", writeoff: "I4", refund: "I4",
  export: "I8", aging: "I4", "review-week": "I13", wc: "I8",
  pay: "I6", redate: "I12", discard: "I6", tax: "I5", lock: "I5", "paper-check": "I5", recover: "I5", meal: "I1",
  void: "I6", ach: "I9", vendor: "I7", register: "I12", certified: "I11", attack: "I10",
  start: "I12", swarm: "I13", branch: "I13", heal: "I6", hold: "I6", "print-checks": "I5",
};

/** Compare the two processes to each other, not to a product-specific precision/rounding helper. */
async function clocks(w: World, shifted: boolean) {
  let last = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = Date.now();
    const [sample] = await w.admin<{ pg: Date; stamp: Date }[]>`
      select clock_timestamp() as pg, uuid_extract_timestamp(uuidv7()) as stamp`;
    const after = Date.now();
    const { pg, stamp } = must(sample, "PG clock sample");
    const values = [before, after, pg.getTime(), stamp.getTime()];
    const spread = Math.max(...values) - Math.min(...values);
    const node = new Date(before).toISOString(), nodeAfter = new Date(after).toISOString();
    last = `Node ${node}–${nodeAfter}, PG ${pg.toISOString()}, UUID ${stamp.toISOString()}`;
    if (spread <= 50) return { node, nodeAfter, pg: pg.toISOString(), uuid: stamp.toISOString(), spreadMs: spread };
  }
  throw new Error(`Clock preflight >50ms (shifted=${shifted}): ${last}`);
}
async function setClock(w: World, at: number) {
  const file = must(process.env.FAKETIME_TIMESTAMP_FILE, "isolated shard clock");
  const busy = await w.count`pg_stat_activity where backend_type = 'client backend'
    and pid <> pg_backend_pid() and xact_start is not null`;
  assert.equal(busy, 0, "business transactions must be idle before the jump");
  const before = new Date().getTime();
  if (at <= before || at < w.clock.now().getTime()) throw new Error("A running shard clock cannot move backward");
  const real = Number(execFileSync("date", ["+%s%3N"], {
    encoding: "utf8", env: { PATH: process.env.PATH },
  }));
  writeFileSync(`${file}.next`, `${at >= real ? "+" : ""}${((at - real) / 1000).toFixed(3)}s\n`);
  renameSync(`${file}.next`, file);
  if (Math.abs(Date.now() - at) > 50) throw new Error(`Shard did not jump: expected ${new Date(at).toISOString()}, got ${new Date().toISOString()}`);
  w.clock.advance(at - w.clock.now().getTime());
}

export interface Card {
  id: string; jobId: string; link: Link; companyId: string;
  site: fixtures.Site & { latitude: number; longitude: number; radius_m: number };
  sites: { from: string; state: Job["state"] }[];
  terms: { from: string; pay: string; bill: string; shiftPay?: string; shiftBill?: string }[];
  currentPremium: { shift_pay: string | null; shift_charge: string | null };
  alternateClassId?: string;
}
export interface Sheet {
  job: string; end: string; revision: string; days: string[]; shifts: boolean; bonus: string; approved: boolean;
  /** Released to the client although its pay is not approved yet. */
  billable?: boolean;
  bonusFrom?: string;
  production?: boolean;
  reimburse?: bigint;
  leave?: { date: string; amount: bigint; hours: string; origin: "sick" | "prenatal" }[];
}
export interface Check {
  id: string; worker: string; client: string; end: string; payDate: string; hours: O.Q;
  /** The paper check that paid it, and whether the firm wrote that check itself. */
  number?: string; written?: true;
  readonly draftGross: bigint; readonly gross: bigint; readonly net: bigint;
  withheld: bigint; recovery: bigint; held: boolean; paidOut?: boolean; taxed?: boolean; locked?: boolean; voided?: boolean; reimburse: bigint;
  /** The bank sent a deposit of this check back. */
  returned?: boolean;
  voidedOn?: string;
  /** The overpaid week this check pays back. */
  source?: string;
  /** The opening balance on file the moment this check locked. A later correction does not reprint the stub. */
  opening?: { day: string; gross: bigint; net: bigint };
}
export interface Bill {
  id: string; client: string; end: string; subtotal: bigint; tax: bigint; amounts: O.ArMovement[];
}
type Meter = { ms: number; sql: number };

export class Simulation {
  readonly w: World;
  readonly workload: Workload;
  readonly coverage = O.coverageLedger(live);
  readonly checked: Partial<Record<O.Invariant, number>> = { I13: 1 };
  readonly findings: O.Finding[] = [];
  readonly ceilings: (O.Finding & { exact: string; deltaCents: number })[] = [];
  readonly blockedActs: { step: number; cause: string }[] = [];
  measures = new Map<string, Meter[]>();
  readonly clients = new Map<string, string>();
  readonly portals = new Map<string, { link: Link; issued: string }>();
  readonly people = new Map<string, string>();
  readonly cards = new Map<string, Card>();
  readonly sheets = new Map<string, Sheet>();
  readonly newest = new Map<string, string>();
  readonly checks: Check[] = [];
  readonly checksById = new Map<string, Check>();
  readonly checksByWorker = new Map<string, Check[]>();
  readonly jobsByWorker = new Map<string, Job[]>();
  readonly jobsByClient = new Map<string, Job[]>();
  readonly jobs = new Map<string, Job>();
  readonly workers = new Map<string, Workload["workers"][number]>();
  readonly firms = new Map<string, string | null>();
  readonly employerIds = new Map<string, string>();
  readonly achIds = new Map<string, string>();
  readonly recoveries = new Map<string, { sourceEnd: string; sourcePayDate: string; limit: bigint; balance: bigint }>();
  readonly bills = new Map<string, Bill>();
  readonly vendorIssued = new Map<string, string>();
  readonly meals = new Map<string, Set<string>>();
  readonly outside = new Map<string, { day: string; amount: bigint }[]>();
  /** Where two fair readings of a rule give different cents. Both are worked out here, before drip-v2 is asked. */
  readonly policies: { check: string; byLine: string; byInvoice: string; differenceUsd: string; step: number }[] = [];
  /** Each issued line that was credited, with what the line-by-line rule has given back so far. */
  readonly creditLines = new Map<string, O.CreditLine[]>();
  /** Principal and tax already credited, by invoice and line. Each memo rounds the running total, never its own share. */
  readonly credited = new Map<string, { principal: bigint; tax: bigint }>();
  readonly invoiced = new Map<string, O.Billing>();
  readonly concessions = new Map<string, Map<string, { subtotal: bigint; tax: bigint; work: O.Billing }>>();
  readonly receipts = new Map<string, { id: string; client: string; parts: O.ArMovement[]; invoices: string[] }>();
  readonly movements = new Map<string, O.ArMovement[]>();
  readonly postings: { day: string; account: string; delta: bigint }[] = [];
  /** Dated changes to a worker's sick leave bank. */
  readonly sickChanges = new Map<string, { date: string; hours: string }[]>();
  /** Money a deduction took by mistake, waiting for the worker's next check. */
  readonly givingBack = new Map<string, bigint>();
  readonly openings = new Map<string, { day: string; gross: bigint; net: bigint }>();
  /** Each imported opening file by legal employer number. */
  readonly openingFiles = new Map<string, { versionId: string; cutoff: string; workers: number }>();
  /** Social Security wages for the year, as last sent to the tax provider, one per paycheck. */
  taxAsks: number[] = [];
  vendorPaid: string[] = [];
  readonly placementFees: { day: string; amount: bigint }[] = [];
  hiredOn = "";
  readonly januaryProviderWorkers = new Set<string>();
  readonly probes: Awaited<ReturnType<typeof clocks>>[] = [];
  /** The hours behind each client-week's latest invoice. Different hours now mean there is something new to bill. */
  readonly billedAs = new Map<string, string>();
  /** Worker-weeks the office keeps back, with the hold's id. */
  readonly onHold = new Map<string, string>();
  /** Overpaid worker-weeks that were waived or repaid outside payroll. */
  readonly resolved = new Set<string>();
  readonly milestones = new Map<Milestone, number>();
  readonly branchMinima: { check: string; branch: number; after: number; acts: Act[]; tries: number }[] = [];
  /** Every act made so far, in order. A swarm's trace replays without the swarm. */
  readonly trace: Act[] = [];
  private inside = false;
  queryCount = 0;
  peakSampledRss = 0;
  readonly files: ReturnType<typeof blobStorage>;
  readonly vertex: ReturnType<typeof fixtures.mockVertex>;
  turn = "";
  step = -1;

  constructor(w: World, workload: Workload, parent?: Simulation) {
    this.w = w;
    this.workload = workload;
    const tracing = channel("tracing:postgres:query:asyncEnd");
    const measure = (m: unknown) => {
      const v = m as { database?: string; query?: string };
      if (v?.database === w.worker.sql.options.database && typeof v.query === "string") this.queryCount++;
    };
    tracing.subscribe(measure);
    w.beforeDrop(async () => { tracing.unsubscribe(measure); });
    for (const p of workload.workers) this.workers.set(p.id, p);
    for (const j of workload.jobs) {
      this.jobs.set(j.id, j);
      addTo(this.jobsByWorker, j.worker, j);
      addTo(this.jobsByClient, j.client, j);
    }
    if (parent) {
      this.files = parent.files; this.vertex = parent.vertex; this.measures = parent.measures;
      const { clients, portals, people, cards, sheets, newest, checks, checksById, checksByWorker, workers, firms, employerIds, achIds, recoveries, bills,
        vendorIssued, meals, outside, credited, creditLines, invoiced, concessions, receipts, movements, postings, sickChanges, givingBack, openings, openingFiles,
        placementFees, hiredOn, billedAs, resolved, onHold } = parent;
      // One clone, so a paycheck or a payment that two books share is still one object in the copy.
      Object.assign(this, structuredClone({ clients, portals, people, cards, sheets, newest, checks, checksById, checksByWorker, workers, firms, employerIds,
        achIds, recoveries, bills, vendorIssued, meals, outside, credited, creditLines, invoiced, concessions, receipts, movements, postings, sickChanges, givingBack,
        openings, openingFiles, placementFees, hiredOn, billedAs, resolved, onHold }));
      return;
    }
    this.files = blobStorage(w);
    this.vertex = fixtures.mockVertex({
      ...payrollVault, ...this.files.routes,
      ...(workload.acts.some((a) => a.kind === "call-off" || a.kind === "report" && a.of === "ai-review") ? {
        "POST /v1/chat/completions": async (req: Request) => ({
          model: RIVER_MODEL.model,
          choices: [{ message: { content: JSON.stringify((await req.text()).includes("Review payroll hours")
            ? { summary: AI_REVIEW, notes: [] } : { kind: "call_off", quote: CALL_OFF, confidence: 1 }) } }],
          usage: { prompt_tokens: 20, completion_tokens: 10 },
        }),
      } : {}),
      ...(workload.nativeOnboarding ? {
        [TAX]: async (req: Request) => {
          const { paychecks } = await req.clone().json() as {
            paychecks: { employee: { employeeId: string; payPeriod: { payDate: string } };
              jurisdictions?: { taxRecordIdentifier: { taxIdentifierId: string }; experienceRate?: number }[];
              aggregatedTaxes: { aggregationType: string }[] }[];
          };
          const ids = new Set(Object.values(sutaTaxIdByState));
          for (const p of paychecks) {
            const { employeeId, payPeriod: { payDate } } = p.employee;
            const january = payDate.startsWith("2027"), expected = january ? .024 : .031;
            const rates = [...new Set((p.jurisdictions ?? []).flatMap(({ taxRecordIdentifier, experienceRate }) =>
              ids.has(taxRecordIdentifier.taxIdentifierId) && experienceRate !== undefined ? [experienceRate] : []))];
            this.check("I12", "SUTA override follows the check's tax year (provider mocked)", [expected], rates);
            if (january && !this.januaryProviderWorkers.has(employeeId)) {
              this.check("I12", "first January tax request has no prior-year YTD taxes (provider mocked)", 0,
                p.aggregatedTaxes.filter((t) => t.aggregationType === "YearToDate").length);
              this.januaryProviderWorkers.add(employeeId);
            }
          }
          return fixtures.calculate(req);
        },
      } : {}),
      ...(workload.acts.some((a) => a.kind === "finance") ? {
        "POST /api/platform/v2/businesses": 201, "POST /api/platform/v2/users": 201,
        "GET /api/platform/v2/invoices": { invoices: [] },
        "POST /api/platform/v2/connect-tokens": () => Response.json({ connectToken: "fixture" }, { status: 201 }),
        "POST /api/platform/v2/embedded-session": () => Response.json({ sessionToken: "fixture" }, { status: 201 }),
      } : {}),
      ...(workload.acts.some((a) => a.kind === "opening-tax") ? {
        [TAX]: async (req: Request) => {
          const { paychecks } = await req.clone().json() as { paychecks: { employee: { employeeId: string };
            workLocations: { compensations: { amount: number }[] }[];
            aggregatedTaxes: { aggregationType: string; aggregateAdjustedGross: number; taxRecordIdentifier: { taxIdentifierId: string } }[] }[] };
          this.taxAsks = paychecks.map((p) => p.aggregatedTaxes.find((t) =>
            t.aggregationType === "YearToDate" && t.taxRecordIdentifier.taxIdentifierId === vertexIds.socialSecurityTaxId)?.aggregateAdjustedGross ?? 0);
          // The product's stand-in reports $280 of wages on every check. Report the wages it was sent instead.
          const answer = await (await fixtures.calculate(req)).json() as { paycheckCalculations: object[] };
          const wages = paychecks.map((p) => p.workLocations.flatMap((l) => l.compensations).reduce((n, c) => n + c.amount, 0));
          return Response.json({ ...answer, paycheckCalculations: answer.paycheckCalculations.map((c, i) =>
            JSON.parse(JSON.stringify(c), (_, v: unknown) => v === 280 ? wages[i] : v)) });
        },
      } : {}),
      ...(workload.acts.some((a) => a.kind === "tax" && a.retry) ? {
        [TAX]: [new Response(null, { status: 429, headers: { "retry-after": "1800" } }),
          (req: Request) => fixtures.calculate(req)],
      } : {}),
    });
  }

  fork(w: World) { return new Simulation(w, this.workload, this); }
  /** A copy's results count as this firm's, found at the act that split them. */
  absorb(child: Simulation) {
    for (const f of child.findings) this.findings.push({ ...f, step: this.step });
    for (const p of child.policies) this.policies.push({ ...p, step: this.step });
    for (const c of child.ceilings) this.ceilings.push({ ...c, step: this.step });
    for (const b of child.blockedActs) this.blockedActs.push({ ...b, step: this.step });
    for (const [key, n] of Object.entries(child.checked) as [O.Invariant, number][]) this.checked[key] = (this.checked[key] ?? 0) + n;
    for (const [key, status] of Object.entries(child.coverage)) if (status !== "NOT_RUN") this.mark(key, status);
    for (const [name, n] of child.milestones) this.sometimes(name, n);
  }
  sometimes(name: Milestone, n = 1) { this.milestones.set(name, (this.milestones.get(name) ?? 0) + n); }
  /** Run one piece of work. A product refusal or crash is written down as a finding and the rest goes on. */
  async faulty(kind: Act["kind"], work: () => Promise<unknown>) {
    try { await work(); }
    catch (error) {
      if (!(error instanceof ProductFault)) throw error;
      this.operationFault(kind, error);
    }
  }
  /** One act of the workload, or one press inside such an act. Only the outer act is a step. */
  async attempt(act: Act, work: () => Promise<unknown> = () => this.run(act)) {
    if (this.inside) return this.faulty(act.kind, work);
    this.trace.push(act);
    this.step++;
    this.inside = true;
    try { await this.faulty(act.kind, work); } finally { this.inside = false; }
  }
  revisionsOf(client: string, end: string) {
    return (this.jobsByClient.get(client) ?? []).flatMap((j) => { const x = this.sheets.get(`${j.id}/${end}`); return x?.approved ? [x.revision] : []; }).sort().join();
  }
  private due(worker: string, end: string) {
    if (this.onHold.has(`${worker}/${end}`)) return 0n;
    const paid = (this.checksByWorker.get(worker) ?? []).filter((c) => c.end === end && !c.voided).reduce((n, c) => n + c.draftGross, 0n);
    const { exact, ceiling } = this.earned(worker, end);
    // The product may round each overtime rate up to a cent. A gap that small is neither pay still owed nor money to take back.
    return ceiling !== null && exact <= paid && paid <= ceiling ? 0n : (paid && ceiling !== null ? ceiling : exact) - paid;
  }
  private earned(worker: string, end: string) {
    const pieces = this.pieces(this.person(worker), end);
    return { exact: O.cents(O.sum(pieces.map((p) => p.exact))),
      ceiling: pieces.every((p) => p.ceiling !== null) ? pieces.reduce((n, p) => n + p.ceiling!, 0n) : null };
  }
  /** Wages earned at a client that no paycheck has yet. */
  owed(client: string, end: string) {
    return [...new Set((this.jobsByClient.get(client) ?? []).map((j) => j.worker))].map((w) => this.due(w, end)).reduce((n, due) => due > 0n ? n + due : n, 0n);
  }
  overpaid(worker: string, end: string) {
    const decision = this.recoveries.get(worker);
    return this.due(worker, end) < 0n && !this.resolved.has(`${worker}/${end}`) && !(decision?.sourceEnd === end && decision.balance === 0n);
  }
  mark(key: string, status: O.Coverage) {
    const before = this.coverage[key];
    if (!before) throw new Error(`I13: undeclared coverage ${key}`);
    if (priorities.indexOf(status) > priorities.indexOf(before)) this.coverage[key] = status;
  }
  check(invariant: O.Invariant, check: string, expected: unknown, actual: unknown, ...proved: string[]) {
    this.checked[invariant] = (this.checked[invariant] ?? 0) + 1;
    // Nothing earns credit without being called in this same workload.
    for (const key of proved) {
      const [, group, name] = key.split("/");
      if (group && ["operations", "links", "settles"].includes(group) && ![...this.measures.keys()].some((k) => k.split("#")[0] === name))
        throw new Error(`I13: "${check}" credits ${key}, which this workload never called`);
    }
    const ok = isDeepStrictEqual(expected, actual);
    if (!ok) this.findings.push({ invariant, check, expected: expected ?? null, actual: actual ?? null, step: this.step });
    for (const key of proved) this.mark(key, ok ? "PROVEN" : "FAIL");
    return ok;
  }
  operationFault(kind: Act["kind"], error: ProductFault) {
    this.findings.push({ source: "operation", invariant: actInvariant[kind], check: `${kind}: unexpected refusal or crash`,
      expected: "expected operation to complete", actual: error.message, step: this.step });
  }
  gross(check: string, exact: O.Q, ceiling: bigint | null, actual: bigint | null, key: string) {
    const cents = O.cents(exact);
    if (ceiling !== null && actual !== null && O.ceilingOnly(exact, ceiling, actual)) {
      this.checked.I1 = (this.checked.I1 ?? 0) + 1;
      this.ceilings.push({ invariant: "I1", check, exact: `${exact[0]}/${exact[1]}`,
        expected: fixed(cents), actual: fixed(actual), deltaCents: Number(actual - cents), step: this.step });
      return ceiling;
    }
    if (!this.check("I1", check, fixed(cents), actual === null ? null : fixed(actual), key))
      this.findings.at(-1)!.exact = `${exact[0]}/${exact[1]}`;
    return cents;
  }
  async timed<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.queryCount, start = performance.now();
    try { return await work(); }
    finally {
      const samples = this.measures.get(key) ?? [];
      samples.push({ ms: performance.now() - start, sql: this.queryCount - before });
      this.measures.set(key, samples);
    }
  }
  metrics() {
    const quantile = (list: number[], p: number) => list.sort((a, b) => a - b)[Math.ceil(p * list.length) - 1];
    return Object.fromEntries([...this.measures].map(([op, entries]) => [op, {
      calls: entries.length,
      p50_ms: Number(quantile(entries.map((e) => e.ms), .5)?.toFixed(2)),
      p95_ms: Number(quantile(entries.map((e) => e.ms), .95)?.toFixed(2)),
      sql: entries.reduce((n, e) => n + e.sql, 0),
      p95_sql: quantile(entries.map((e) => e.sql), .95),
    }]));
  }
  async call<I, F, P extends Plan>(
    op: Op<I, F, P>, input: unknown, want?: string, mode?: Act["mode"], link?: Link,
  ): Promise<Verdict<P>> {
    const key = opKey(op.name, link ? "links" : "operations");
    const press = (opToSend = op, args = input) =>
      link ? this.w.link(opToSend as LinkOp<I, F, P>, args, link) : this.w.act(opToSend, args, STEVE);
    const send = () => this.timed(op.name, () => press());
    const refused = mode === "stale" || want === "invalid_input" || want === "ach_file_id_exhausted";
    const before = refused ? await effects(this.w) : null;
    const burst = async () => {
      if (mode === "double") return Promise.all([press(), press()]);
      const held = this.w.midway(op, "write");
      const leading = press(held.op);
      try {
        await Promise.race([held.reached, leading.then((v) => {
          throw new ProductFault(`${op.name}: lead did not reach write (${wordOf(v)})`);
        })]);
        const rival = press();
        // Wait for a real PG lock waiter, not a timing guess.
        return await Promise.all([leading, rival, this.w.blocked().finally(held.go)]).then(([a, b]) => [a, b]);
      } finally { held.go(); }
    };
    let first: Verdict<P>, second: Verdict<P> | undefined;
    try {
      [first, second] = mode === "double" || mode === "barrier"
        ? await this.timed(`${op.name}#${mode}`, burst) as [Verdict<P>, Verdict<P>]
        : [await send()];
    } catch (error) {
      this.mark(key, "FAIL");
      throw new ProductFault(`${op.name}: ${String(error)}`);
    }
    if (second) {
      if (!this.check("I10", `${op.name}: double response`, [want, want], [wordOf(first), wordOf(second)]))
        this.mark(key, "FAIL");
      // A real timeout on either contender is a finding; use the successful
      // contender (if any) for downstream reconciliation, not a refused one.
      if (!planned(first) && planned(second)) first = second;
      const changeId = (input as { changeId?: string }).changeId;
      if (changeId && planned(first) && !this.check("I10", `${op.name}: double commits one change`, 1,
        await this.w.count`change where id = ${changeId}::uuid`)) this.mark(key, "FAIL");
    }
    if (mode === "lost") {
      // The first answer never arrived, so nothing here may look at it. The same press goes out again.
      const state = await effects(this.w);
      try { first = await send(); } catch (error) { this.mark(key, "FAIL"); throw new ProductFault(`${op.name}: retry after a lost answer: ${String(error)}`); }
      if (!this.check("I10", `${op.name}: retry after a lost answer changes nothing`, true, isDeepStrictEqual(state, await effects(this.w)))) this.mark(key, "FAIL");
      else this.sometimes("lost_answer_retried");
    }
    const word = wordOf(first);
    if ((mode === "replay" || second) && (want ? word === want : planned(first))) {
      const state = await effects(this.w);
      let again: string;
      try { again = wordOf(await send()); }
      catch (error) { again = `crashed: ${String(error)}`; }
      const after = await effects(this.w);
      if (!this.check("I10", `${op.name}: same changeId has no second effect`, { word, unchanged: true },
        { word: again, unchanged: isDeepStrictEqual(state, after) })) this.mark(key, "FAIL");
    }
    if (refused) {
      const unchanged = this.check("I10", `${op.name}: rejected press has no effect`, { word: want, unchanged: true },
        { word, unchanged: isDeepStrictEqual(before, await effects(this.w)) });
      this.mark(key, unchanged ? "EXPECTED_REFUSAL" : "FAIL");
      if (unchanged && mode === "stale") this.sometimes("stale_press_refused");
      return first;
    }
    if (want && want !== word || !want && !planned(first)) {
      this.mark(key, "FAIL");
      throw new ProductFault(`${op.name}: expected ${want ?? "plan"}, got ${JSON.stringify(first)}`);
    }
    this.mark(key, planned(first) ? "EXERCISED_ONLY" : "EXPECTED_REFUSAL");
    return first;
  }
  async plan<I, F, P extends Plan>(op: Op<I, F, P>, input: unknown, want?: string, mode?: Act["mode"], link?: Link): Promise<P> {
    const result = await this.call(op, input, want, mode, link);
    if (!planned(result)) throw new Error(`${op.name}: ${JSON.stringify(result)}`);
    return result;
  }
  /** The product must refuse with this word and commit no row anywhere. Defaults to the firm's own admin. */
  async denied<I, F, P extends Plan>(op: Op<I, F, P>, input: unknown, want: string | readonly string[],
    as: { who?: Parameters<World["act"]>[2]; link?: Link; label?: string; invariant?: O.Invariant } = {}) {
    const before = await effects(this.w);
    let word: string;
    try {
      const result = await this.timed(op.name, async () => as.link
        ? this.w.link(op as LinkOp<I, F, P>, input, as.link) : this.w.act(op, input, as.who ?? STEVE));
      word = wordOf(result);
    } catch (error) { word = `crashed: ${String(error)}`; }
    const unchanged = isDeepStrictEqual(before, await effects(this.w));
    const wanted = typeof want === "string" ? [want] : want;
    const ok = this.check(as.invariant ?? "I10", `${op.name}: ${as.label ?? "refused press has no effect"}`,
      { word: wanted.includes(word) ? word : wanted.join(" or "), unchanged: true }, { word, unchanged });
    this.mark(opKey(op.name, as.link ? "links" : "operations"), ok ? "EXPECTED_REFUSAL" : "FAIL");
  }
  press() { return id(this.w.clock.now()); }
  today() { return dateIn(this.w.clock.now(), this.workload.zone); }
  /** A shard has one clock, so every copy of the firm moves with it. */
  async jump(at: string, copies: readonly Simulation[] = []) {
    const ms = Date.parse(at);
    if (ms === this.w.clock.now().getTime()) return;
    await setClock(this.w, ms);
    for (const { w } of copies) if (w !== this.w) w.clock.advance(ms - w.clock.now().getTime());
    this.probes.push(await clocks(this.w, true));
  }
  site(state: Job["state"], upstate = false) {
    return { ...SITES[state], ...(upstate && ALBANY), latitude: clocked.latitude, longitude: clocked.longitude, radius_m: 100 };
  }
  async setup() {
    const { w, workload } = this;
    const initial = Date.parse(workload.start);
    const shifted = !workload.unshifted;
    assert.equal(process.env.SIM_SHIFTED_CLOCK === "1", shifted);
    assert.equal(SESSION.idle_in_transaction_session_timeout, shifted ? 0 : 15_000, "wrong transaction timeout mode");
    assert.equal(SESSION.statement_timeout, shifted ? 0 : 15_000, "wrong statement timeout mode");
    assert.equal(SESSION.lock_timeout, shifted ? 0 : 3_000, "wrong row-lock timeout mode");
    assert.equal(w.worker.catalog.operations, catalog.operations, "use real wiring catalog");
    this.probes.push(await clocks(w, shifted));
    if (shifted) {
      if (Math.abs(Date.now() - (initial - 3 * 86400000)) > 120000) throw new Error("Clock preload did not apply the initial offset");
      const midnight = new Date(Date.now());
      midnight.setUTCHours(24, 0, 1, 0);
      await setClock(w, midnight.getTime());
      this.probes.push(await clocks(w, true));
      await this.jump(workload.start);
    } else w.clock.advance(initial - w.clock.now().getTime());
    await trackEffects(w);
    const firms = workload.employers.map((e, i) => ({
      ...e, fein: e.fein ?? (workload.employers.length === 1 ? null : `12-34567${String(i).padStart(2, "0")}`),
    }));
    const register = workload.acts.some((a) => a.kind === "register");
    if (register && firms.length === 1 && !firms[0]!.fein) firms[0]!.fein = "12-3456789";
    for (const { id, fein } of firms) this.firms.set(id, fein);
    const states = ["PA", "CA", "CO", "AK", "NV", "OH", "TX", "KY", "NY", "OR", "WA"];
    const years = new Set([this.today().slice(0, 4), ...workload.acts.flatMap((a) => [
      ...(a.at ? [a.at.slice(0, 4)] : []), ...("end" in a ? [a.end.slice(0, 4)] : []),
      ...("payDate" in a && a.payDate ? [a.payDate.slice(0, 4)] : []),
      ...(a.kind === "swarm" ? [O.nextDay(a.from, 7 * a.weeks + 40).slice(0, 4)] : []),
    ])]);
    const suta = { accounts: Object.fromEntries(states.map((s) => [s, "17-1234567"])),
      ...Object.fromEntries([...years].map((y) => [y, Object.fromEntries(states.map((s) => {
        const suta = workload.nativeOnboarding && y === "2027" ? "2.4" : "3.1";
        // Oregon paid leave is a tax like any other here: the firm is exempt, so the mock tax stays $42.50.
        return [s, s === "OR" ? { suta, leave: [{ from: `${y}-01-01`, exempt: true }] } : suta];
      }))])) };
    w.env({ ...vaultEnv(), VERTEX_PAYROLL_URL: "https://payroll-test.vertexcloud.com/payroll", PUBLIC_URL: "https://app.example",
      ...(workload.nativeOnboarding && { TWILIO_ACCOUNT_SID: "AC", TWILIO_AUTH_TOKEN: "SK", TWILIO_API_KEY_SID: "SK" }) });
    await w.seed.workspacePatch({
      country: "US", time_zone: workload.zone, features: { backoffice: true, ...(workload.nativeOnboarding && { texting: true }) },
      ats: { week_ending: "sunday", timeclock: { daily_overtime_hours: null, weekly_overtime_hours: 40, breaks: "unpaid", maximum_shift_hours: 24 } },
      backoffice: {
        ...fixtures.reporting(firms.length === 1 ? firms[0]!.fein : null), ...SETTINGS, first_invoice_number: 1, payment_terms_days: 30,
        ...(workload.sickSize && { sick_size: workload.sickSize }),
        ...(workload.biweeklyAnchor ? { payroll_schedule: { frequency: "biweekly", anchor: workload.biweeklyAnchor } } : {}),
        ...(firms.length > 1 ? { employers: firms.map(({ fein, name }, i) => ({ fein, name, ...fixtures.CONTACT,
          ohio_employer_id: null, kentucky_account_number: null, ach_company_id: `123456789${i}`,
        })) } : {}),
        suta_rates: Object.fromEntries([w.workspaceId, ...firms.map((e) => e.fein ?? w.workspaceId)].map((k) => [k, suta])),
      },
      ...(workload.workers.some((e) => e.bank) ? fixtures.ACH : {}),
    });
    for (const { who, rate } of workload.commissions ?? []) {
      const saved = await w.act(setSetting, { id: this.press(), accountId: RECRUITERS[who], key: "account.commission_rate", value: Number(rate), seen: null }, STEVE);
      if (!planned(saved)) throw new Error(`commission rate for ${who}: ${wordOf(saved)}`);
    }
    const earliest = workload.acts.reduce((min, a) => "end" in a && a.end < min ? a.end : min, this.today());
    const from = workload.nativeOnboarding ? this.today() : O.nextDay(earliest, -(workload.tenure ?? 60));
    this.hiredOn = from;
    const reportsHires = workload.acts.some((a) => a.kind === "new-hire");
    for (const e of firms) this.employerIds.set(e.id, await fixtures.seedEmployer(w, e.fein, e.fein ? e.name : null));
    for (const c of workload.clients) {
      const data = {
        ...(c.tax ? { sales_tax_rate: c.tax } : {}),
        ...(c.paServiceFee ? { sales_tax_basis: "pa_service_fee", invoice_with_hours: true } : {}),
        ...(c.vendorTerms === undefined ? {} : { vendor: true, payment_terms_days: c.vendorTerms, pay_when_paid: !c.fixedVendorTerms }),
        ...(c.split ? { invoice_split_by: ["po", "cost_center", "worksite"] } : {}),
      };
      this.clients.set(c.id, await w.seed.company({ name: c.id, kind: c.split ? "client" : "prospect", data }));
    }
    for (const [i, p] of workload.workers.entries()) {
      const person = await w.seed.person({ name: p.id });
      this.people.set(p.id, person);
      if (workload.nativeOnboarding) continue;
      const tax = String(123450001 + i);
      const deductions = p.deduction ? [{
        id: this.press(), name: "Fixture withholding", timing: "after_tax", installment_usd: p.deduction.installment,
        cap_usd: p.deduction.cap ?? null, ...(p.deduction.annual ? { annual_cap_usd: p.deduction.annual } : {}),
      }] : [];
      const bank = (account: string, type: string) => ({
        sealed: seal(JSON.stringify({ routing: "021000021", account, type })), last_four: account.slice(-4),
      });
      const primary = p.bank ? bank(p.bank.account, "checking") : null;
      const secondary = p.bank?.split ? { ...bank("0002222", "savings"), amount_usd: p.bank.split,
        fingerprint: digest("fixture savings account 0002222"), entry_fingerprint: digest("fixture savings entry 0002222") } : null;
      await fixtures.seedEmployment(w, person, {
        payroll: { ...fixtures.PAYROLL, ...(reportsHires && { legal_last_name: "Morgan", date_of_birth: "1990-05-01" }), deductions,
          ...(p.sick && { sick_opening_hours: { [`${p.sick.place === "NY" ? "NY:" : ""}${this.firms.get(p.employer)}`]: p.sick.opening } }),
          ...(p.contractor ? { is_1099: true, w4: null } : {}) },
        tax_id: { sealed: seal(tax), last_four: tax.slice(-4) },
        ...(primary ? { bank_account: primary, ...(secondary ? { bank_split: secondary } : {}) } : {}),
      }, { hiredOn: from, employerId: must(this.employerIds.get(p.employer), "legal employer") });
      if (primary && !p.bank?.untested) {
        const tested = `${O.nextDay(this.today(), -20)}T16:00:00Z`;
        await w.seed.run({ kind: "ach_prepare", status: "done", data: {
          effective_date: tested.slice(0, 10), locked_at: tested, sent_at: tested,
          emitted_prenotes: [
            { person_id: person, digest: digest(primary.sealed) },
            ...(secondary ? [{ person_id: person, digest: secondary.entry_fingerprint }] : []),
          ],
        } });
      }
    }
    for (const j of workload.jobs) if (!j.starts) await this.place(j, from);
    if (workload.nativeOnboarding) for (const [i, p] of workload.workers.entries()) {
      if (this.jobsByWorker.get(p.id)?.every((j) => j.vendor)) continue;
      const { legal_given_names: _, ...profile } = fixtures.WORKER_PAY;
      const bank = (account: string, type: string) => ({ account, type, routing: "021000021" });
      await this.plan(bo["backoffice.edit_payroll"], {
        changeId: this.press(), personId: this.people.get(p.id), fein: this.firms.get(p.employer),
        payroll: { ...profile, is_1099: p.contractor ?? false, w4: p.contractor ? null : fixtures.PAYROLL.w4,
          ...(p.bank ? { bank_name: `Fixture ${p.id}` } : {}),
          ...(p.deduction ? { deductions: [{ id: this.press(), name: "Fixture garnishment", timing: "after_tax",
            installment_usd: p.deduction.installment, cap_usd: p.deduction.cap ?? null,
            ...(p.deduction.annual ? { annual_cap_usd: p.deduction.annual } : {}) }] } : {}),
          ...(p.sick ? { sick_opening_hours: [{ fein: `${p.sick.place === "NY" ? "NY:" : ""}${this.firms.get(p.employer)}`, hours: p.sick.opening }] } : {}) },
        taxId: String(123450001 + i), bankAccount: p.bank ? bank(p.bank.account, "checking") : null,
        bankSplit: p.bank?.split ? { ...bank("0002222", "savings"), amountUsd: p.bank.split } : null,
      }, "edited");
    }
  }
  async place(j: Job, from: string) {
    const { w, workload } = this, until = O.nextDay(this.today(), 450);
    const personId = must(this.people.get(j.worker), j.worker), companyId = must(this.clients.get(j.client), j.client);
    const site = this.site(j.state, j.upstate), applicationId = this.press();
    const alternateClassId = j.certified && workload.nativeOnboarding ? this.press() : undefined;
    const premium = { shift_pay: j.shiftPay ?? null, shift_charge: j.shiftBill ?? null };
    const fein = this.firms.get(this.person(j.worker).employer);
    const jobId = await w.seed.job({ companyId, title: j.id, ownerId: STEVE_ID, data: {
      ...(j.convertFee ? { type: "contract_to_hire", fee: j.convertFee, currency: "USD" } : { type: "contract" }), site, ...premium,
      ...(workload.nativeOnboarding ? { shift: { days: ["mon", "tue", "wed", "thu", "fri", "sun"], start: "08:00", end: "16:00" },
        openings: null, currency: "USD", rate: { pay: j.pay, charge: j.bill, unit: j.unit ?? "hour" } } : {}),
      ...(workload.clients.find((c) => c.id === j.client)?.split ?
        { purchase_order: `PO-${j.id}`, cost_center: `Unit ${j.id}` } : {}),
      ...(fein ? { employer_fein: fein } : {}),
      ...(j.certified ? { wc_class_code: "8810", prevailing_wage: { project_name: "Bridge", project_number: "007",
        classification: "Electrician", cash_fringe_usd: "0",
        ...(alternateClassId ? { classifications: [{ id: alternateClassId, classification: "Laborer", rates: { cash_fringe_usd: "0" } }] } : {}),
      } } : {}),
    } });
    const link = { id: applicationId, hash: digest(`${workload.seed}/${j.id}`) };
    await w.seed.card({ id: applicationId, jobId, personId, status: "sourced" });
    await w.seed.workerLink(link.id, link.hash);
    const placement = {
      type: "contract", placed_on: from, start_on: from, ends_on: until, guarantee_days: 90,
      pay: j.pay, charge: j.bill, unit: j.unit ?? "hour", currency: "USD",
      ...(alternateClassId && { classification_pay: { [alternateClassId]: j.pay } }),
      ...(j.unit === "week" ? { exempt: j.exempt ?? false } : {}),
      ...(j.allowance ? { weekly_allowances: [{ kind: "per_diem", amount: j.allowance, billable: false, note: "Travel" }] } : {}),
      ...(!j.unit || j.unit === "hour" ? {
        overtime_charge: O.money(O.by(O.q(j.bill), O.q("1.5"))), double_time_charge: O.money(O.by(O.q(j.bill), O.q(2))),
      } : { overtime_charge: null, double_time_charge: null }),
      fee: null, fee_percent: null, fell_off: null, splits: this.splits(), installments: [],
      ...(j.vendor ? { pay_to_id: must(this.clients.get(j.vendor), j.vendor) } : {}),
    };
    await this.plan(ao["ats.move"], { jobId, to: "placed", moves: [{ applicationId, seen: "sourced" }],
      rejection: null, changeId: this.press(), placement }, "moved");
    this.cards.set(j.id, {
      id: applicationId, link, jobId, companyId, site, sites: [{ from, state: j.state }], alternateClassId,
      terms: [{ from, pay: j.pay, bill: j.bill, shiftPay: j.shiftPay, shiftBill: j.shiftBill }], currentPremium: premium,
    });
  }

  card(job: string) { return must(this.cards.get(job), job); }
  job(job: string) { return must(this.jobs.get(job), job); }
  person(worker: string) { return must(this.workers.get(worker), worker); }
  move(client: string, part: O.ArMovement) {
    const list = this.movements.get(client) ?? [];
    list.push(part); this.movements.set(client, list);
  }
  post(day: string, debit: string, credit: string, delta: bigint) {
    this.postings.push({ day, account: debit, delta }, { day, account: credit, delta: -delta });
  }
  work(week: string, jobs: readonly Job[], billing = false) {
    const sheets = jobs.flatMap((j) => {
      const row = this.sheets.get(`${j.id}/${week}`);
      return row?.approved || billing && row?.billable ? [row] : [];
    });
    const work = sheets.flatMap((row): O.Work[] => {
      const card = this.card(row.job);
      const unit = this.job(row.job).unit ?? "hour";
      return row.days.flatMap((hours, i) => {
        if (O.q(hours)[0] === 0n) return [];
        const date = O.nextDay(week, i - 6);
        const rate = must(card.terms.findLast((term) => term.from <= date), "dated rate");
        const site = must(card.sites.findLast((site) => site.from <= date), "dated site");
        return [{ job: row.job, date, hours, state: site.state, pay: rate.pay, bill: rate.bill,
          billOt: O.money(O.by(O.q(rate.bill), O.q("1.5"))), billDt: O.money(O.by(O.q(rate.bill), O.q(2))),
          ...(unit === "day" ? { dayRate: true } : {}), ...(unit !== "hour" ? { billByDay: true } : {}),
          ...(row.shifts ? { shiftPay: rate.shiftPay, shiftBill: rate.shiftBill } : {}),
        }];
      });
    });
    return { work, production: sheets.some((s) => s.production), bonus: fixed(sheets.reduce((sum, s) => sum + O.cents(s.bonus), 0n)),
      datedBonuses: sheets.flatMap(({ bonus, bonusFrom, end }) => bonusFrom ? [{ from: bonusFrom, end, bonus: O.q(bonus) }] : []),
      leave: sheets.flatMap((s) => s.leave ?? []).reduce((sum, l) => sum + l.amount, 0n),
      reimburse: sheets.reduce((sum, s) => sum + (s.reimburse ?? 0n) +
        (s.days.some((h) => O.q(h)[0]) ? O.cents(this.job(s.job).allowance ?? "0") : 0n), 0n) };
  }

  async record(a: Extract<Act, { kind: "record" }>) {
    const key = `${a.job}/${a.end}`, prev = this.sheets.get(key), changeId = this.press();
    const job = this.job(a.job), leaves = a.leaves ?? (a.leave && [a.leave]);
    const alternate = this.card(a.job).alternateClassId;
    const adjustments = [
      ...(a.bonus ? [{ kind: a.production ? "production_bonus" : "bonus", amount: a.bonus,
        ...(a.bonusFrom && { earned: { from_day: a.bonusFrom, through_day: a.end } }) }] : []),
      ...(a.reimburse ? Object.entries(a.reimburse).map(([kind, amount]) =>
        ({ kind: kind === "perDiem" ? "per_diem" : kind, amount, billable: false })) : []),
      ...(a.reimburse && job.allowance ?
        [{ kind: "per_diem", amount: job.allowance, from_placement: true, billable: false }] : []),
    ];
    const hours = {
      previousId: a.mode === "stale" ? null : this.newest.get(a.job) ?? null, weekEnding: a.end,
      ...(job.exempt ? { billDays: a.days.map((h) => O.q(h)[0] > 0n) } : { days: a.days }),
      ...(a.shifts ? { shiftDays: a.days.map((h) => O.q(h)[0] > 0n) } : {}),
      ...(alternate ? { classifications: a.days.map((h, i) => i % 2 && O.q(h)[0] ? alternate : null) } : {}),
      ...(leaves ? { paidNotWorked: leaves } : {}),
      ...(adjustments.length ? { adjustments } : {}),
    };
    const result = await this.call(ao["ats.record_hours"], { applicationId: this.card(a.job).id, changeId, hours },
      a.expect ?? (a.mode === "stale" ? "conflict" : "recorded"), a.mode);
    if (a.mode === "stale" || !planned(result)) return;
    this.newest.set(a.job, changeId);
    this.sheets.set(key, { job: a.job, end: a.end, revision: changeId, days: a.days, shifts: a.shifts ?? false,
      bonus: a.bonus ?? prev?.bonus ?? "0", bonusFrom: a.bonus ? a.bonusFrom : prev?.bonusFrom, approved: false,
      production: a.bonus ? a.production : prev?.production,
      reimburse: a.reimburse ? Object.values(a.reimburse).reduce((n, x) => n + O.cents(x), 0n) : prev?.reimburse,
      leave: leaves?.map((l) => ({ ...l, amount: O.cents(O.by(O.q(l.hours),
        O.q(must(this.card(a.job).terms.findLast((term) => term.from <= l.date), "leave rate").pay))) })) });
  }
  async importHours(a: Extract<Act, { kind: "csv-hours" }>) {
    const card = this.card(a.job), op = ao["ats.import_hours"];
    const file = { companyId: card.companyId, headers: ["Worker", "Date", "Hours"],
      mapping: { worker: 0, worker_kind: "name", date: 1, hours: 2 },
      rows: a.days.flatMap((h, i) => h === "0" ? [] : [[this.job(a.job).worker, O.nextDay(a.end, i - 6), h]]) };
    const preview = await this.plan(op, file, "preview");
    await this.plan(op, { ...file, changeId: this.press(), revisions: preview.revisions, seenRows: preview.rows,
      seenWeeks: preview.weeks }, "imported", a.mode);
    const [saved] = await this.w.admin<{ id: string; qty: string }[]>`
      select h.id::text, h.quantity::text as qty from hours h join placement p on p.id = h.placement_id
      where p.application_id = ${card.id}::uuid and h.data->>'week_ending' = ${a.end}
        and h.status = 'submitted' order by h.id desc limit 1`;
    if (!saved) throw new ProductFault(`${op.name}: no persisted hours revision`);
    this.check("I6", "CSV-imported hours", O.qty(O.sum(a.days.map(O.q))), O.qty(O.q(saved.qty)), opKey(op.name));
    this.newest.set(a.job, saved.id);
    this.sheets.set(`${a.job}/${a.end}`, { job: a.job, end: a.end, revision: saved.id,
      days: a.days, shifts: false, bonus: "0", approved: false });
  }
  async punch(a: Extract<Act, { kind: "punch" }>) {
    const { link } = this.card(a.job), key = `${a.job}/${a.end}`;
    const prev = this.sheets.get(key), days = prev?.days.slice() ?? Array<string>(7).fill("0");
    const index = 6 - Math.round((Date.parse(a.end) - Date.parse(a.day)) / 86400000);
    if (index < 0 || index > 6) throw new Error("Punch outside its week");
    const send = (input: object, result: string) => this.plan(ats.links["ats.punch"], input, result, a.mode, link);
    const openingId = this.press();
    let last = openingId;
    if (a.live) {
      await send({ kind: "in", changeId: openingId, ...clocked }, "clocked");
      const meals = !a.missedMeal && this.job(a.job).state === "CA" && a.hours > 5 ? Math.ceil(a.hours / 10) : 0;
      const wait = async (hours: number) => this.jump(new Date(this.w.clock.now().getTime() + hours * 3600000).toISOString());
      for (let i = 0; i < meals; i++) {
        await wait(4);
        await send({ kind: "meal_start", openingId, changeId: this.press(), seen: 2 * i }, "meal");
        await wait(.5);
        await send({ kind: "meal_end", openingId, changeId: this.press(), seen: 2 * i + 1 }, "meal");
      }
      await wait(a.hours - 4 * meals);
      last = this.press();
      await send({ kind: "out", openingId, changeId: last, ...clocked }, "clocked");
    } else {
      const breakMinutes = a.missedMeal ? 0 : 30;
      const elapsed = 8 * 60 + a.hours * 60 + breakMinutes;
      const endTime = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
      await send({ kind: "typed", dates: [a.day], startTime: "08:00", endTime, breakMinutes, changeId: last }, "recorded");
    }
    days[index] = O.qty(O.plus(O.q(days[index] ?? "0"), O.q(a.hours)));
    this.newest.set(a.job, last);
    this.sheets.set(key, { job: a.job, end: a.end, revision: last, days, shifts: false, bonus: "0", approved: false });
  }
  async approve(a: Extract<Act, { kind: "approve" }>) {
    const sheets = a.jobs.map((j) => must(this.sheets.get(`${j}/${a.end}`), `hours ${j}/${a.end}`));
    const approvals = sheets.map((s) => ({ applicationId: this.card(s.job).id, revisionId: s.revision }));
    // The client's week is already billed, and this worker was left out of it.
    if (sheets.some(({ job: id }) => { const j = this.job(id); return this.billedAs.has(`${j.client}/${a.end}`) && !this.checksByWorker.get(j.worker)?.some((c) => c.end === a.end); }))
      this.sometimes("approval_after_cutoff");
    if (a.portal) {
      const link = await this.portal(a.portal);
      if (a.all) {
        const page = await this.plan(ats.links["ats.portal"], { weekEnding: a.end }, "listed", undefined, link);
        if (!page.approveAll) throw new ProductFault("ats.portal_approve_all: no approve-all offer");
        this.check("I6", "approve-all preview includes exactly the nominated revisions", sorted(sheets.map((s) => s.revision)),
          sorted(page.approveAll.approvals.map((r) => r.revisionId)));
        await this.plan(ats.links["ats.portal_approve_all"], page.approveAll, "approved", a.mode, link);
      } else await this.plan(ats.links["ats.portal_approve"], {
        question: null, approvals: approvals.map((v, i) => ({ ...v, jobId: this.card(sheets[i]!.job).jobId, weekEnding: a.end })),
      }, "approved", a.mode, link);
      for (const s of sheets) s.approved = true;
    } else {
      // Max press size is 100; large workloads use multiple bounded commits.
      for (let i = 0; i < approvals.length; i += 50) {
        try {
          await this.plan(ao["ats.approve_hours"], { weekEnding: a.end, changeId: this.press(),
            approvals: approvals.slice(i, i + 50) }, "recorded", a.mode);
          for (const s of sheets.slice(i, i + 50)) s.approved = true;
        } catch (error) {
          if (!(error instanceof ProductFault)) throw error;
          this.operationFault("approve", error);
        }
      }
    }
    const saved = await this.w.admin<{ id: string; qty: string }[]>`
      select id::text, quantity::text as qty from hours
      where pay_status = 'approved' and id = any(${sheets.map((s) => s.revision)}::uuid[])`;
    const grouped = Object.fromEntries(sheets.filter((s) => s.approved && !this.job(s.job).exempt)
      .map((s) => [s.job, O.qty(O.sum([...s.days, ...(s.leave ?? []).map((l) => l.hours)].map(O.q)))]));
    const savedById = new Map(saved.map(({ id, qty }) => [id, qty]));
    const got = Object.fromEntries(sheets.filter((s) => !this.job(s.job).exempt).flatMap((s) => {
      const hours = savedById.get(s.revision);
      // The product cannot store an empty timesheet, so it keeps one millionth of an hour. It prices to nothing.
      return hours === undefined ? [] : [[s.job, O.q(hours)[1] === 1_000_000n && O.q(hours)[0] === 1n ? "0" : O.qty(O.q(hours))]];
    }));
    this.check("I6", "approved hours by assignment", grouped, got,
      a.portal ? opKey(a.all ? "ats.portal_approve_all" : "ats.portal_approve", "links") : opKey("ats.approve_hours"));
  }
  async portal(client: string, sees?: readonly string[]) {
    const saved = this.portals.get(client), issued = this.today();
    if (!sees && saved && issued < O.nextDay(saved.issued, 29)) return saved.link;
    const contact = saved?.link.id ??
      await this.w.seed.person({ companyId: this.clients.get(client), kind: "contact", name: "Approver" });
    const { url } = await this.plan(ao["ats.share_portal"], { id: this.press(), contactId: contact, ...(sees && { sees }), ...(saved && { replace: true }) });
    const link = { id: contact, hash: digest(must(url, "portal URL").split(".").at(-1) ?? "") };
    this.portals.set(client, { link, issued });
    return link;
  }
  async question(a: Extract<Act, { kind: "question" }>) {
    const card = this.card(a.job), sheet = this.sheets.get(`${a.job}/${a.end}`);
    if (!sheet) { this.blockedActs.push({ step: this.step, cause: "no revision to question" }); return; }
    const job = this.job(a.job), link = await this.portal(job.client);
    const op = ats.links["ats.portal_approve"], note = "Please check Friday before approving.";
    await this.plan(op, { question: { personId: this.people.get(job.worker), note },
      approvals: [{ jobId: card.jobId, applicationId: card.id, weekEnding: a.end, revisionId: sheet.revision }] },
    "questioned", a.mode, link);
    const [saved] = await this.w.admin<{ note: string | null; status: string }[]>`
      select data->'question'->>'note' as note, bill_status as status from hours where id = ${sheet.revision}::uuid`;
    this.check("I6", "questioned time remains pending", { note, status: "pending" }, saved, opKey(op.name, "links"));
  }
  async attendance(a: Extract<Act, { kind: "attendance" }>) {
    const applicationId = this.card(a.job).id, op = ao["ats.mark_attendance"];
    await this.plan(op, { applicationId, changeId: this.press(), attendance: { day: a.day, mark: "no_show" } },
      "recorded", "replay");
    const [mark] = await this.w.admin<{ id: string }[]>`select id::text from activity
      where application_id = ${applicationId}::uuid and kind = 'attendance' and data->>'day' = ${a.day}`;
    this.check("I13", "reported no-show is recorded", true, !!mark, opKey(op.name));
    if (!a.remove || !mark) return;
    const remove = ao["ats.remove_attendance"];
    await this.plan(remove, { applicationId, markId: mark.id, changeId: this.press() }, "removed", "replay");
    this.check("I13", "attendance removal retains a marked history row", 1,
      await this.w.count`activity where id = ${mark.id}::uuid and data ? 'removed'`, opKey(remove.name));
  }
  async w4(a: Extract<Act, { kind: "w4" }>) {
    const card = this.card(a.job), personId = this.people.get(this.job(a.job).worker);
    await this.w.seed.signedIn(card.id, card.link.hash);
    const op = backoffice.links["backoffice.save_worker_payroll"];
    const page = await this.plan(backoffice.links["backoffice.worker_payroll"], {}, "shown", undefined, card.link);
    const { extra_withholding: _, ...answers } = fixtures.PAYROLL.w4;
    const changeId = this.press();
    const extra = a.replacement ? "25.50" : "10.00";
    await this.plan(op, { changeId, seen: page.seen, payroll: fixtures.WORKER_PAY,
      w4: fixtures.signing({ ...answers, extra_withholding: extra }) }, "edited", "replay", card.link);
    const [saved] = await this.w.admin<{ signed: string; extra: string; replaced: number }[]>`
      select data#>>'{payroll,w4,signed,id}' as signed, data#>>'{payroll,w4,extra_withholding}' as extra,
        (select count(*)::int from jsonb_array_elements(coalesce(data#>'{payroll,w4_history}', '[]')) old
          where old ? 'signed') as replaced
      from employment where person_id = ${personId}::uuid`;
    this.check("I5", "signed W-4 replacement retains prior signed form", [changeId, extra, a.replacement ? 1 : 0],
      saved ? [saved.signed, saved.extra, saved.replaced] : null, opKey(op.name, "links"));
  }
  async i9(a: Extract<Act, { kind: "i9" }>) {
    const { id: applicationId, link } = this.card(a.job), personId = this.people.get(this.job(a.job).worker);
    const op = bo["backoffice.edit_i9"], signer = "Fixture Manager", signer_title = "Manager";
    const documents = [{ list: "A", title: "EAD with photo (I-766)", issuing_authority: "USCIS",
      number: "SIM1234567", expires_on: a.reverify ? "2028-12-15" : "2026-12-15", receipt: false }];
    if (!a.reverify) {
      const phone = await this.w.seed.signedIn(applicationId, link.hash, { i9: true });
      const sign = ats.links["ats.sign_eligibility"];
      await this.plan(sign, { first_name: "Alex", last_name: "Morgan", middle_initial: null, other_last_names: null,
        address: fixtures.PAYROLL.home_address, date_of_birth: "05/01/1990", ssn: "123-45-0001", email: null, phone,
        signature: "Alex Morgan", status: "authorized_noncitizen", expiration: "12/15/2026",
        document: { kind: "i94", number: "123456789A1" } }, "signed", "replay", link);
      this.check("I13", "I-9 signed under employment", 1, await this.w.count`employment
        where person_id = ${personId}::uuid and (data->'i9') ? ${applicationId}`, opKey(sign.name, "links"));
    }
    await this.plan(op, { changeId: this.press(), personId, applicationId,
      ...(a.reverify ? { kind: "reverify", seen: 0, reverify: { signer, signer_title, documents } }
        : { kind: "section2", section2: { signer, signer_title, documents, first_day_on: this.today(),
          business_name: "Cedar Staffing", business_address: fixtures.PAYROLL.home_address, additional_info: null } }),
    }, "edited", "replay");
    this.check("I13", a.reverify ? "I-9 Supplement B saved once" : "I-9 Section 2 attested",
      1, await this.w.count`employment where person_id = ${personId}::uuid and
        (data->'i9'->${applicationId}) ? ${a.reverify ? "reverified" : "section2"}`, opKey(op.name));
  }
  async edit(a: Extract<Act, { kind: "job-premium" | "move-site" | "rate" }>) {
    const card = this.card(a.job);
    const input = { id: card.jobId, changeId: this.press(), kind: "job" };
    if (a.kind === "job-premium") {
      const to = { shift_pay: a.pay, shift_charge: a.bill };
      await this.plan(ao["ats.edit_job"], { ...input, seen: card.currentPremium, to }, "edited", a.mode);
      card.currentPremium = to;
    } else if (a.kind === "move-site") {
      const to = this.site(a.state);
      await this.plan(ao["ats.edit_job"], { ...input, siteChange: "move", moveOn: a.from, seen: { site: card.site }, to: { site: to } }, "edited", a.mode);
      card.sites.push({ from: a.from, state: a.state }); card.sites.sort((x, y) => x.from.localeCompare(y.from));
      card.site = to;
      this.sometimes("state_transfer");
    } else {
      const { record } = await this.plan(ao["ats.placement"], { placedApplicationId: card.id });
      const { placed_by: _placed, prior_payees: _prior, ...seenPlacement } = must(record.placement, "placement");
      const { earlier_rates: _earlier, ...kept } = seenPlacement;
      const rates = { pay: a.pay, charge: a.bill, overtime_charge: O.money(O.by(O.q(a.bill), O.q("1.5"))),
        double_time_charge: O.money(O.by(O.q(a.bill), O.q(2))),
        ...(a.shiftPay === undefined ? {} : { shift_pay: a.shiftPay }), ...(a.shiftBill === undefined ? {} : { shift_charge: a.shiftBill }) };
      const quote = a.reprice ? await this.plan(ao["ats.preview_weeks"], {
        jobId: card.jobId, applicationId: card.id, rates, from: a.from,
      }) : null;
      const sheet = a.end ? this.sheets.get(`${a.job}/${a.end}`) : undefined;
      await this.plan(ao["ats.move"], {
        jobId: card.jobId, changeId: this.press(), to: "placed", moves: [{ applicationId: card.id, seen: "placed" }],
        rejection: null, seenPlacement, placement: { ...kept, ...rates }, effectiveFrom: a.from,
        ...(quote && sheet ? { correction: { preview: quote.preview, reason: "Fixture correction", revisions: [sheet.revision] } } : {}),
      }, "moved", a.mode);
      card.terms.push({ from: a.from, pay: a.pay, bill: a.bill, shiftPay: a.shiftPay, shiftBill: a.shiftBill });
      card.terms.sort((x, y) => x.from.localeCompare(y.from));
      if (quote && sheet) {
        const [latest] = await this.w.admin<{ id: string; status: string }[]>`
          select id::text, pay_status as status from hours
           where slice_id = (select slice_id from hours where id = ${sheet.revision}::uuid)
             and id <> ${sheet.revision}::uuid and status = 'submitted'`;
        const replacement = must(latest, "current repriced revision");
        this.newest.set(a.job, replacement.id);
        this.check("I6", "rate correction preserves approval", sheet.approved, replacement.status === "approved");
        sheet.revision = replacement.id;
      }
    }
  }
  async callOff(a: Extract<Act, { kind: "call-off" }>) {
    const { id: applicationId, jobId } = this.card(a.job);
    const personId = this.people.get(this.job(a.job).worker);
    const phone = "+14155550132", cover = "+14155550133";
    await this.w.seed.identity({ kind: "phone", handle: phone, personId, consent: "consented" });
    const candidate = await this.w.seed.person({ name: "Cover candidate" });
    await this.w.seed.identity({ kind: "phone", handle: cover, personId: candidate, consent: "consented" });
    await this.w.seed.activity({ personId: candidate, kind: "consent", status: "sent",
      data: { kind: "phone", handle: cover, to: "consented", via: "applied" } });
    await this.w.seed.account({ kind: "agent", handle: "agent:fixture-cover", ownerId: STEVE_ID,
      data: { name: "Cover", color: 0, owner_only: true } });
    await this.w.seed.card({ jobId, personId: candidate, status: "sourced" });
    const op = messaging.hooks.twilio_text.receive;
    const arrival = { is: "words", event: this.press(), sender: CAST.NUMBER, from: phone, subject: "", body: CALL_OFF,
      answers: [], code: null, proof: `SM${"a".repeat(32)}`, at: this.w.clock.now() };
    for (let i = 0; i < 2; i++) {
      const result = await this.timed(op.name, () => this.w.act(op, { arrivals: [arrival] }, "worker"));
      if (wordOf(result) !== "received") throw new ProductFault(`${op.name}: ${JSON.stringify(result)}`);
      await this.w.tick(0);
    }
    const [row] = await this.w.admin<{ id: string }[]>`select id::text from activity where kind = 'attendance'
      and application_id = ${applicationId} and data->>'day' = ${a.day} and data->>'mark' = 'call_off'`;
    this.check("I13", "replayed worker SMS marks one call-off", 1, await this.w.count`activity where kind = 'attendance'
      and application_id = ${applicationId} and data->>'day' = ${a.day} and data->>'mark' = 'call_off'`);
    const offers = row ? await this.w.admin<{ input: unknown }[]>`select data#>'{approval,input}' as input from chat
      where data->'approval'->>'operation' = 'ats.send_placement_text'
        and data#>>'{approval,input,refill,attendanceMarkId}' = ${row.id}` : [];
    if (!this.check("I13", "call-off opens an ATS cover offer", 1, offers.length)) return;
    const send = ao["ats.send_placement_text"];
    const queued = await this.plan(send, offers[0]!.input, "queued", "replay");
    this.check("I13", "approving cover queues one replacement shift offer", 1, "queued" in queued ? queued.queued : null, opKey(send.name));
  }
  async separate(a: Extract<Act, { kind: "separate" }>) {
    const { id: applicationId, jobId } = this.card(a.job);
    const personId = this.people.get(this.job(a.job).worker), move = ao["ats.move"];
    const { record } = await this.plan(ao["ats.placement"], { placedApplicationId: applicationId });
    const { start_on, ends_on, fell_off } = must(record.placement, "staffed placement");
    await this.plan(move, { jobId, to: "placed", moves: [{ applicationId, seen: "placed" }], rejection: null,
      changeId: this.press(), seenWindow: { start_on, ends_on, fell_off },
      dropOut: { on: a.day, cause: "lack_of_work", reason: "Fixture project completed" } }, "moved", "replay");
    const op = bo["backoffice.unemployment_claims"], save = bo["backoffice.save_unemployment_claim"];
    const [placement] = await this.w.admin<{ id: string }[]>`
      select id::text from placement where application_id = ${applicationId} order by id desc limit 1`;
    const claim = { placement_id: must(placement, "separated placement").id, claim_number: "FIXTURE-1",
      state: "PA", received_on: a.day, reply_by: O.nextDay(a.day, 14), status: "open" };
    await this.plan(save, { changeId: this.press(), personId, claim }, "added", "replay");
    const { rows } = await this.plan(op, { personId }, "listed");
    this.check("I12", "unemployment claim follows the separated assignment", [[claim.placement_id, claim.claim_number, claim.reply_by]],
      rows.map((r) => [r.placement_id, r.claim_number, r.reply_by]), opKey(op.name), opKey(save.name));
  }
  /** The previous provider's year for one worker, as the file the firm uploads. */
  openingCsv(worker: string, gross: bigint) {
    const ssn = String(123450001 + this.workload.workers.findIndex((w) => w.id === worker)), wages = fixed(gross);
    const { net, taxes } = O.openingFigures(gross);
    return [
      PAYROLL_OPENING_HEADER.join(","),
      `${ssn},summary,gross,${wages},${wages},,,,,PA`,
      `${ssn},summary,net,${fixed(net)},${fixed(net)},,,,,`,
      `${ssn},compensation,regular,${wages},${wages},,,,,`,
      ...taxes.map(([code, tax, taxable]) =>
        `${ssn},tax,${code},${fixed(tax)},${fixed(tax)},${fixed(taxable)},${fixed(taxable)},${wages},${wages},`),
    ].join("\n");
  }
  /** Reading a tax number belongs to the worker process; the product's own comparison runs behind the test lane. */
  async taxIdLane() {
    await this.w.answers({ operations: backoffice.workerOnly, lanes: backoffice.lanes, reads: { "backoffice.match_tax_ids": "tax_ids" } });
    Object.assign(this.w.worker.lanes, { tax_ids: workerLane(this.w.worker.sql, whoOf("user", STEVE, this.w.workspaceId)) });
    this.mark(opKey("backoffice.match_tax_ids", "workerOnly"), "MOCKED (not proven)");
    this.mark(O.capability("backoffice", "lanes", "tax_ids"), "MOCKED (not proven)");
  }
  async opening(a: Extract<Act, { kind: "opening" }>) {
    const worker = this.job(a.job).worker, fein = must(this.firms.get(this.person(worker).employer), "employer number");
    const gross = O.cents(a.wages ?? "9000"), money = { day: a.day, gross, net: O.openingFigures(gross).net };
    const op = bo["backoffice.import_payroll_opening"], settle = backoffice.settles["backoffice.import_payroll_opening"];
    await this.taxIdLane();
    const changeId = this.press();
    const result = await this.timed(op.name, () => this.w.through(op, settle, { changeId, fein,
      cutoff: a.day, paidThroughWeekEnding: a.day, replaces: null, csv: this.openingCsv(worker, gross) }, STEVE));
    if (!planned(result) || result.status !== "added") throw new ProductFault(`${op.name}: ${JSON.stringify(result)}`);
    this.check("I12", "opening balance import matches one worker", 1, result.workers, opKey(op.name), opKey(op.name, "settles"));
    this.openings.set(worker, money);
    this.openingFiles.set(fein, { versionId: changeId, cutoff: a.day, workers: 1 });
  }

  /** What a client owes for a week. Each legal employer sends its own invoice, and each invoice rounds its tax once. */
  billing(client: string, end: string, employer?: string): O.Billing {
    const { tax, paServiceFee } = must(this.workload.clients.find((r) => r.id === client), client);
    const invoices = new Map<string, Map<string, Job[]>>();
    for (const j of this.jobsByClient.get(client) ?? []) {
      const firm = this.person(j.worker).employer, workers = invoices.get(firm) ?? new Map<string, Job[]>();
      if (employer !== undefined && firm !== employer) continue;
      addTo(workers, j.worker, j); invoices.set(firm, workers);
    }
    const priced = [...invoices.values()].map((workers) => O.invoiceOf([...workers.values()].map((jobs) =>
      O.billing(this.work(end, jobs, true).work, end, tax, paServiceFee ? "pa_service_fee" : "gross")), tax));
    const book = O.invoiceOf(priced, tax), owed = priced.reduce((n, p) => n + p.tax, 0n);
    return { ...book, tax: owed, total: book.subtotal + owed };
  }
  async bill(a: Extract<Act, { kind: "bill" }>) {
    const client = must(this.workload.clients.find((r) => r.id === a.client), a.client);
    const companyId = must(this.clients.get(a.client), a.client), target = { companyId, weekEnding: a.end };
    const cohorts = new Map<string, Job[]>();
    for (const j of this.jobsByClient.get(a.client) ?? []) addTo(cohorts, j.worker, j);
    const book = this.billing(a.client, a.end);
    const k = `${a.client}/${a.end}`, earlier = this.invoiced.get(k);
    const preview = await this.plan(bo["backoffice.invoice"], target), { seen } = preview;
    if (!earlier) this.check("I2", "invoice preview total", fixed(book.total), preview.total && fixed(O.cents(preview.total)), opKey(bo["backoffice.invoice"].name));
    const entered = { ...target, seen: a.mode === "stale" ? "0".repeat(64) : seen, changeId: this.press() };
    if (a.mode === "stale" || a.expect && a.expect !== "issued") {
      await this.call(bo["backoffice.issue_invoice"], entered, a.expect ?? "conflict", a.mode);
      return;
    }
    const issued = await this.plan(bo["backoffice.issue_invoice"], entered, "issued", a.mode);
    const invoiceId = must(issued.invoiceId, "issued invoice");
    const ids = issued.invoiceIds.length ? issued.invoiceIds : [invoiceId];
    const [saved] = await this.w.admin<{ total: string; tax: string }[]>`
      select (select coalesce(sum(total), 0)::text from invoice where id = any(${ids}::uuid[])) as total,
        (select coalesce(sum(amount), 0)::text from line where invoice_id = any(${ids}::uuid[]) and code = 'sales_tax') as tax`;
    const row = must(saved, "saved invoice");
    const prior = earlier ?? { subtotal: 0n, tax: 0n, total: 0n, hours: O.q(0) };
    let bill = book.subtotal - prior.subtotal, tax = book.tax - prior.tax;
    const credits = this.concessions.get(k);
    // Unchanged workers on a multi-worker invoice keep their negotiated
    // concessions. Only a reversal of the credited work restores a concession.
    for (const [job, posted] of credits ?? []) {
      const work = O.billing(this.work(a.end, [this.job(job)]).work, a.end,
        client.tax, client.paServiceFee ? "pa_service_fee" : "gross");
      if (work.subtotal === posted.work.subtotal && work.tax === posted.work.tax &&
          O.qty(work.hours) === O.qty(posted.work.hours) && JSON.stringify(work.byState) === JSON.stringify(posted.work.byState)) continue;
      bill += posted.subtotal;
      tax += posted.tax;
      credits!.delete(job);
    }
    if (!earlier) this.check("I10", "invoice preview equals the issued invoice", preview.total && fixed(O.cents(preview.total)), fixed(O.cents(row.total)));
    this.check("I2", "issued client subtotal", fixed(bill), fixed(O.cents(row.total) - O.cents(row.tax)), opKey(bo["backoffice.issue_invoice"].name));
    this.check("I3", "sales tax and credit/reissue total", [fixed(tax), fixed(bill + tax)], [fixed(O.cents(row.tax)), fixed(O.cents(row.total))]);
    if (client.split && !earlier) {
      const jobs = [...cohorts.values()].flat().filter((j) => this.work(a.end, [j]).work.length > 0);
      const savedSplits = await this.w.admin<{ by: [string, string | null][] | null }[]>`
        select data#>'{split,by}' as by from invoice where id = any(${ids}::uuid[])`;
      const keys = savedSplits.map(({ by }) => {
        const { po, cost_center, worksite } = Object.fromEntries(by ?? []);
        return `${po}:${cost_center}:${worksite}`;
      });
      this.check("I2", "split documents preserve purchase order, cost center and site",
        sorted(jobs.map((j) => {
          const site = must(this.card(j.id).site.address, "split worksite address");
          const address = JSON.stringify([site.line1, site.line2 ?? "", site.city, site.state, site.zip]
            .map((part) => part.trim().replace(/\s+/gu, " ").toUpperCase()));
          return `PO-${j.id}:UNIT ${j.id.toUpperCase()}:${address}`;
        })), sorted(keys), opKey(bo["backoffice.issue_invoice"].name));
      this.check("I2", "one issued document per declared split", jobs.length, ids.length, opKey(bo["backoffice.issue_invoice"].name));
    }
    const [paidHours] = await this.w.admin<{ qty: string }[]>`
      select coalesce(sum(case when kind = 'reversal' then -abs((data->>'quantity')::numeric)
        else (data->>'quantity')::numeric end), 0)::text as qty from line where invoice_id = any(${ids}::uuid[])
        and code in ('regular','overtime','double_time','itemized_overtime','day') and not (data ? 'credit_of')`;
    // A partial concession reverses only remaining dollars, not a fractional ownership of hours.
    this.check("I6", "net billed hours or day units", O.qty(O.minus(book.hours, prior.hours)), O.qty(O.q(paidHours?.qty ?? "0")));
    if ([...cohorts.values()].flat().some((j) => (this.cards.get(j.id)?.sites.length ?? 0) > 1) && !earlier) {
      const states = await this.w.admin<{ state: string; amount: string }[]>`
        select data->>'state' as state, sum(amount)::text as amount from line
        where invoice_id = any(${ids}::uuid[]) and code in ('regular', 'overtime', 'double_time', 'day') group by 1`;
      this.check("I2", "invoice work-state attribution", Object.fromEntries(Object.entries(book.byState).map(([s, v]) => [s, fixed(v)])),
        Object.fromEntries(states.map(({ state, amount }) => [state, fixed(O.cents(amount))])), opKey(ao["ats.edit_job"].name));
    }
    const part: O.ArMovement = { kind: "invoice", amount: bill + tax, day: this.today() };
    this.invoiced.set(k, book);
    this.billedAs.set(k, this.revisionsOf(a.client, a.end));
    this.bills.set(a.as, { id: invoiceId, client: a.client, end: a.end, subtotal: book.subtotal, tax: book.tax, amounts: [part] });
    this.move(a.client, part); this.post(part.day, "AR", "Revenue", bill); this.post(part.day, "AR", "Tax", tax);
  }

  async ar(client: string, end: string) {
    const expected = O.receivables(this.movements.get(client) ?? []);
    const view = await this.plan(bo["backoffice.invoices"], { weekEnding: end });
    if (view.status !== "invoices") throw new Error(`Expected A/R list, got ${view.status}`);
    const rows = view.owed.filter((r) => r.companyId === this.clients.get(client));
    const owed = rows.reduce((total, r) => total + O.cents(r.owedUsd), 0n);
    const credit = rows.reduce((total, r) => total + O.cents(r.unappliedCreditUsd), 0n);
    this.check("I4", "A/R roll-forward", fixed(expected.ar - expected.unapplied), fixed(owed), opKey(bo["backoffice.invoices"].name));
    this.check("I4", "unapplied cash", fixed(expected.unapplied), fixed(credit), opKey(bo["backoffice.invoices"].name));
  }
  async fee(a: Extract<Act, { kind: "fee" }>) {
    const companyId = must(this.clients.get(a.client), a.client), day = this.today(), direct = a.terms === "direct";
    const jobId = await this.w.seed.job({ companyId, title: a.as, ownerId: STEVE_ID,
      data: { type: "perm", site: this.site("PA"), employer_fein: this.firms.get(this.person(a.worker).employer) } });
    const applicationId = await this.w.seed.card({ jobId, personId: this.people.get(a.worker), status: "sourced" });
    await this.plan(ao["ats.move"], { jobId, to: "placed", moves: [{ applicationId, seen: "sourced" }],
      rejection: null, changeId: this.press(), placement: {
        type: direct ? "contingent" : "retained", placed_on: day, start_on: null, ends_on: null, guarantee_days: null, pay: null, charge: null,
        unit: null, overtime_charge: null,
        currency: "USD", fee: fixed((direct ? 1n : 2n) * O.cents(a.amount)), fee_percent: null, fell_off: null,
        splits: this.splits(), installments: direct ? [] : [
          { milestone: "retainer", amount: a.amount }, { milestone: "placement", amount: a.amount },
        ],
      },
    }, "moved");
    this.placementFees.push({ day, amount: (direct ? 1n : 2n) * O.cents(a.amount) });
    await this.billFee(a, applicationId, a.amount, direct ? 1 : 2);
  }
  /** Who shares the commission on a placement, and how much of it. */
  splits() {
    return this.workload.commissions?.map(({ who, share }) => ({ name: who, share, memberAccountId: RECRUITERS[who] })) ?? [{ name: "Fixture", share: 100 }];
  }
  /** Bill each installment of one placement's fee, and find it in the fee list before and gone from it after. */
  async billFee(a: { client: string; as: string; mode?: Act["mode"] }, applicationId: string, amount: string, installments: number) {
    const day = this.today(), companyId = this.clients.get(a.client);
    const op = bo["backoffice.invoices"], issue = bo["backoffice.issue_invoice"], fees = bo["ats.fees"];
    const client = must(this.workload.clients.find((c) => c.id === a.client), a.client);
    const fee = O.cents(amount), tax = O.invoiceTax(O.q(amount), O.q(0), client.tax ?? "0", "gross"), total = fee + tax;
    const waiting = async () => (await this.plan(fees, { billing: true, companyId })).billing
      ?.filter((row) => row.application_id === applicationId).map((row) => row.fee && fixed(O.cents(row.fee))) ?? null;
    this.check("I2", "unbilled placement fee is listed", [fixed(fee * BigInt(installments))], await waiting(), opKey(fees.name));
    let latest: Bill | undefined;
    for (let n = 0; n < installments; n++) {
      const list = await this.plan(op, { show: "fees" }, "fees");
      if (list.status !== "fees") throw new ProductFault(`${op.name}: expected fee list`);
      const candidate = list.placementFees.find((p) => p.applicationId === applicationId);
      if (!candidate?.issue) throw new ProductFault(`${op.name}: missing fee installment ${n + 1}: ${JSON.stringify(candidate)}`);
      this.check("I2", "quoted fee installment", fixed(total), candidate.amountUsd, opKey(op.name));
      const result = await this.plan(issue, { ...candidate.issue, changeId: this.press() }, "issued", a.mode);
      const invoiceId = must(result.invoiceId, "fee invoice");
      const [row] = await this.w.admin<{ total: string }[]>`select total::text from invoice where id = ${invoiceId}`;
      this.check("I2", "issued fee installment", fixed(total), row?.total ?? null, opKey(issue.name));
      const part = { kind: "invoice" as const, amount: total, day };
      this.move(a.client, part);
      this.post(day, "AR", "Placement fees", fee); this.post(day, "AR", "Tax", tax);
      latest = { id: invoiceId, client: a.client, end: day, subtotal: fee, tax, amounts: [part] };
    }
    this.check("I2", "billed placement fee leaves the list", [], await waiting(), opKey(fees.name));
    this.bills.set(a.as, must(latest, "fee invoice"));
  }
  /** Money that lowers what a client owes, in the client's ledger, on its invoice and in the general ledger. */
  settle(bill: Bill | undefined, client: string, kind: O.ArMovement["kind"], amount: bigint, account: string) {
    const part = { kind, amount, day: this.today() } as const;
    this.move(client, part); bill?.amounts.push(part); this.post(part.day, account, "AR", amount);
    return part;
  }
  bookReceipt(as: string, id: string, client: string, received: bigint, selected: readonly { invoice: string; amount: string; msp?: string }[]) {
    const parts: O.ArMovement[] = selected.flatMap(({ invoice, amount, msp }) => {
      const bill = must(this.bills.get(invoice), invoice);
      return [this.settle(bill, client, "cash", O.cents(amount), "Cash"),
        ...(msp ? [this.settle(bill, client, "msp", O.cents(msp), "MSP fees")] : [])];
    });
    const unapplied = received - parts.filter(({ kind }) => kind === "cash").reduce((n, p) => n + p.amount, 0n);
    if (unapplied) parts.push(this.settle(undefined, client, "deposit", unapplied, "Cash"));
    this.receipts.set(as, { id, client, parts, invoices: selected.map(({ invoice }) => invoice) });
  }
  async money(a: Extract<Act, { kind: "credit" | "receipt" | "undo-receipt" | "writeoff" | "refund" }>) {
    const issue = bo["backoffice.issue_invoice"];
    const changeId = this.press(), paidOn = this.today();
    const press = (input: object) => this.plan(issue, { changeId, ...input }, "issued", a.mode);
    if (a.kind === "receipt") {
      const selected = a.allocations ?? (a.invoice ? [{ invoice: a.invoice, amount: a.amount, msp: a.msp }] : []);
      const input = a.oldest ? { companyId: this.clients.get(a.client),
        invoiceIds: [...selected].reverse().map((v) => this.bills.get(v.invoice)?.id) } :
        selected.length === 1 && !selected[0]?.msp
        ? { invoiceId: this.bills.get(selected[0]!.invoice)?.id } : {
          companyId: this.clients.get(a.client), ...(selected.length ? { allocations: selected.map((x) => ({
            invoiceId: this.bills.get(x.invoice)?.id, amountUsd: x.amount, ...(x.msp ? { mspFeeUsd: x.msp } : {}),
           })) } : { invoiceIds: [], confirmCredit: true, ...(a.employer && { employerId: this.employerIds.get(a.employer) }) }),
        };
      const result = await press({ ...input, amountUsd: a.amount, paidOn });
      const id = must(result.invoiceId, "receipt payment id");
      this.bookReceipt(a.as, id, a.client, O.cents(a.amount), selected);
      const [saved] = await this.w.admin<{ amount: string }[]>`select amount::text from payment where id = ${id}::uuid`;
      this.check("I4", "saved cash receipt", fixed(O.cents(a.amount)), fixed(O.cents(must(saved, "receipt row").amount)), opKey(issue.name));
      await this.ar(a.client, this.bills.get(selected[0]?.invoice ?? "")?.end ?? this.today());
    } else if (a.kind === "undo-receipt") {
      const receipt = must(this.receipts.get(a.receipt), a.receipt);
      const bills = receipt.invoices.map((label) => must(this.bills.get(label), label)), paidUp = bills.filter((b) => O.receivables(b.amounts).ar === 0n);
      await press({ paymentId: receipt.id, paidOn, reason: "Fixture bank return" });
      const [saved] = await this.w.admin<{ amount: string; root: string }[]>`
        select p.amount::text, o.amount::text as root from payment p
        join payment o on o.id = p.reverses_id where o.id = ${receipt.id}::uuid`;
      const received = receipt.parts.filter((p) => p.kind === "cash" || p.kind === "deposit").reduce((n, p) => n + p.amount, 0n);
      this.check("I4", "saved receipt reversal sign", [fixed(received), fixed(-received)],
        saved ? [fixed(O.cents(saved.root)), fixed(O.cents(saved.amount))] : null, opKey(issue.name));
      for (const part of receipt.parts) {
        const undo = { ...part, amount: -part.amount, day: paidOn };
        this.move(receipt.client, undo);
        // Keep the original receipt's provenance for vendor clocks.
        for (const label of receipt.invoices) {
          const bill = must(this.bills.get(label), label);
          if (bill.amounts.includes(part)) bill.amounts.push({ ...undo, day: part.day });
        }
        this.post(paidOn, part.kind === "msp" ? "MSP fees" : "Cash", "AR", undo.amount);
      }
      if (paidUp.some((b) => O.receivables(b.amounts).ar > 0n)) this.sometimes("payment_reversal_reopens_invoice");
      await this.ar(receipt.client, this.bills.get(receipt.invoices[0] ?? "")?.end ?? this.today());
    } else if (a.kind === "refund") {
      const amount = O.cents(a.amount);
      const result = await press({ companyId: this.clients.get(a.client), paidOn, amountUsd: a.amount, refund: true,
        ...(a.employer && { employerId: this.employerIds.get(a.employer) }) });
      const [saved] = await this.w.admin<{ amount: string }[]>`select amount::text from payment where id = ${result.invoiceId}::uuid`;
      this.check("I4", "client refund is a cash disbursement", fixed(-amount),
        saved ? fixed(O.cents(saved.amount)) : null, opKey(issue.name));
      this.move(a.client, { kind: "refund", amount, day: paidOn });
      this.post(paidOn, "AR", "Cash", amount);
      await this.ar(a.client, this.today());
    } else {
      const bill = must(this.bills.get(a.invoice), a.invoice);
      const amount = O.cents(a.amount);
      if (a.kind === "writeoff") {
        await press({ writeOffInvoiceId: bill.id, amountUsd: a.amount });
        this.settle(bill, bill.client, "writeoff", amount, "Bad debt");
        this.sometimes("write_off_after_partial_payment");
      } else {
        const key = `${bill.client}/${bill.end}`, before = must(this.invoiced.get(key), "original bill model");
        const client = must(this.workload.clients.find(({ id }) => id === bill.client), bill.client);
        const scoped = a.job ? O.billing(this.work(bill.end, [this.job(a.job)]).work, bill.end,
          client.tax, client.paServiceFee ? "pa_service_fee" : "gross") : undefined;
        let lineId: string | undefined;
        if (a.job) {
          const job = this.card(a.job);
          const lines = await this.w.admin<{ id: string }[]>`select id::text from line
            where invoice_id = ${bill.id}::uuid and job_id = ${job.jobId}::uuid and code = 'regular' and not (data ? 'credit_of')`;
          if (lines.length !== 1) throw new ProductFault(`credit target: expected one regular line for ${a.job}, found ${lines.length}`);
          lineId = lines[0]!.id;
        }
        const base = scoped?.subtotal ?? bill.subtotal, baseTax = scoped?.tax ?? bill.tax;
        const sofar = this.credited.get(`${bill.id}/${a.job ?? ""}`) ?? { principal: 0n, tax: 0n }, principal = sofar.principal + amount;
        const byInvoice = O.creditTax(principal, base, baseTax) - sofar.tax;
        // drip-v2 rounds a credit's tax for each line, so that is the one expected amount, fixed before the press. Nothing it saves can change it.
        const { tax: byLine, lines: credited } = O.creditByLine(await this.linesOf(bill), amount, lineId);
        const result = await press({ companyId: this.clients.get(bill.client), creditInvoiceId: bill.id,
          reason: "Fixture concession", amountUsd: a.amount, ...(lineId ? { lineId } : {}) });
        // A refused press never gets here, so it leaves no credit behind.
        this.creditLines.set(bill.id, credited);
        // Rounding once for the invoice is the other fair reading. Where the two differ, both are listed as a product choice.
        if (byLine !== byInvoice) this.policies.push({ check: "credit tax rounded by line, not by invoice", byLine: fixed(-amount - byLine),
          byInvoice: fixed(-amount - byInvoice), differenceUsd: fixed(byInvoice - byLine), step: this.step });
        const [saved] = await this.w.admin<{ total: string }[]>`select total::text from invoice where id = ${result.invoiceId}::uuid`;
        this.check("I3", "partial credit memo total", fixed(-amount - byLine), saved ? fixed(O.cents(saved.total)) : null, opKey(issue.name));
        if (bill.tax && credited.length > 1) this.sometimes("multi_line_taxed_credit");
        this.credited.set(`${bill.id}/${a.job ?? ""}`, { principal, tax: sofar.tax + byInvoice });
        if (sofar.principal) this.sometimes("sequential_partial_credits");
        const part = { kind: "credit", amount: amount + byLine, day: paidOn } as const;
        this.move(bill.client, part); bill.amounts.push(part);
        this.post(paidOn, "Revenue", "AR", amount); this.post(paidOn, "Tax", "AR", byLine);
        this.bills.set(a.as, { ...bill, id: must(result.invoiceId, "credit memo ID"), subtotal: -amount, tax: -byLine, amounts: [part] });
        if (a.job && scoped) {
          const entries = this.concessions.get(key) ?? new Map();
          const prior = entries.get(a.job);
          entries.set(a.job, { subtotal: (prior?.subtotal ?? 0n) + amount, tax: (prior?.tax ?? 0n) + byLine, work: scoped });
          this.concessions.set(key, entries);
        } else this.invoiced.set(key, { ...before, subtotal: before.subtotal - amount, tax: before.tax - byLine, total: before.total - amount - byLine });
      }
      await this.ar(bill.client, bill.end);
    }
  }

  /** The lines of an invoice as issued, with what earlier credits took from each. */
  async linesOf(bill: Bill) {
    const known = this.creditLines.get(bill.id);
    if (known) return known;
    const rows = await this.w.admin<{ id: string; amount: string; tax: string }[]>`select id::text, amount::text, coalesce(data->'tax'->>'amount', '0') as tax
      from line where invoice_id = ${bill.id}::uuid and code <> 'sales_tax' order by id`;
    const lines = rows.map((r) => ({ id: r.id, amount: O.cents(r.amount), tax: O.cents(r.tax), credited: 0n, returned: 0n }));
    const total = (of: "amount" | "tax") => fixed(lines.reduce((n, l) => n + l[of], 0n));
    this.check("I3", "the lines of a credited invoice add up to it", [fixed(bill.subtotal), fixed(bill.tax)], [total("amount"), total("tax")]);
    return lines;
  }

  async export(a: { from: string; through: string }, saved = false) {
    const op = bo[saved ? "backoffice.download_accounting" : "backoffice.export_accounting"], key = opKey(op.name);
    const result = await this.plan(op, { fromDay: a.from, throughDay: a.through });
    let gl: ReturnType<typeof O.journal>;
    try { gl = O.journal(result.quickbooks.map((file) => csvText(file))); }
    catch (error) { this.check("I8", "accounting CSV structure", "valid balanced journal CSV", String(error), key); return; }
    for (const [number, value] of gl.journals) this.check("I8", `journal ${number.slice(0, 3)} imbalance`,
      fixed(value.debit), fixed(value.credit), key);
    this.check("I8", "trial balance", "0.00", fixed(gl.trial), key);
    const expected = new Map<string, bigint>();
    for (const p of this.postings) if (a.from <= p.day && p.day <= a.through) totals(expected, p.account, p.delta);
    const accounts = ["AR", "Revenue", "Placement fees", "Tax", "Cash", "MSP fees", "Bad debt", "Vendor cost", "AP",
      "Wages", "Contractors", "Reimbursements", "Employer tax", "Payroll tax", "Deductions", "Net pay"];
    this.check("I8", "GL A/R tie-out", fixed(expected.get("AR") ?? 0n), fixed(gl.accounts.get("AR") ?? 0n), key);
    for (const name of accounts.slice(1)) this.check("I8", `GL account ${name}`,
      fixed(expected.get(name) ?? 0n), fixed(gl.accounts.get(name) ?? 0n), key);
    this.check("I8", "GL complete posting totals", result.leftOut.length ? "no omitted journal types" : true,
      result.leftOut.length ? result.leftOut : true, key);
  }
  async aging(a: Extract<Act, { kind: "aging" }>) {
    const op = bo["backoffice.invoice_aging"];
    const { rows } = await this.plan(op, { day: a.day }, "exported");
    const actual = new Map<string, bigint>();
    for (const row of rows.slice(1)) totals(actual, row[0]!, O.cents(row[7] || "0"));
    for (const client of this.clients.keys()) {
      const { ar, unapplied } = O.receivables((this.movements.get(client) ?? []).filter((m) => m.day <= a.day));
      this.check("I4", `aging A/R tie-out: ${client}`, fixed(ar - unapplied), fixed(actual.get(client) ?? 0n), opKey(op.name));
    }
  }
  async reviewWeek(a: Extract<Act, { kind: "review-week" }>) {
    const window = { fromDay: O.nextDay(a.end, -6), throughDay: a.day };
    await this.plan(bo["backoffice.commissions"], window, "commissions");
    await this.plan(bo["backoffice.report"], { view: "margin", weekEnding: a.end }, "reported");
    const personId = this.people.get(a.worker);
    await this.plan(bo["backoffice.report"], { ...window, view: "separation", claimantId: personId }, "reported");
    await this.plan(bo["backoffice.unemployment_claims"], { personId });
    const statements = bo["backoffice.statements"];
    const changeId = this.press();
    const { eligible } = await this.plan(statements, { changeId }, "statements");
    const expected = [...this.movements].filter(([, m]) => O.receivables(m).ar > 0n)
      .map(([client]) => must(this.clients.get(client), client));
    this.check("I4", "statement eligibility agrees with open client balances", sorted(expected),
      sorted([...new Set(eligible.map(({ companyId }) => companyId))]), opKey(statements.name));
    if (!a.client) return;
    const companyId = must(this.clients.get(a.client), a.client);
    const matches = eligible.filter((v) => v.companyId === companyId);
    if (!this.check("I4", "fixture statement has one legal-employer balance", 1, matches.length, opKey(statements.name))) return;
    const contactId = await this.w.seed.person({ companyId, kind: "contact", name: "Fixture accounts" });
    await this.w.seed.identity({ personId: contactId, kind: "email", handle: `${a.client}@client.example`, consent: "consented" });
    const { employerId } = matches[0]!;
    const op = bo["backoffice.draft_statement"], settle = backoffice.settles["backoffice.draft_statement"];
    await this.w.seed.mailbox(STEVE_ID, { read_at: this.w.clock.now().toISOString() });
    const draft = () => this.timed(op.name, () => this.w.through(op, settle, { companyId, employerId, changeId }, STEVE));
    const first = await draft();
    if (!planned(first) || first.status !== "drafted") {
      this.mark(opKey(op.name), "FAIL");
      throw new ProductFault(`${op.name}: ${JSON.stringify(first)}`);
    }
    const { ar, unapplied } = O.receivables(this.movements.get(a.client) ?? []);
    const [saved] = await this.w.admin<{ body: string | null; files: { name: string }[] | null }[]>`
      select data->>'body' as body, data->'files' as files from activity where id = ${first.draftId}::uuid`;
    const amount = saved?.body?.match(/Total owed: USD (\d+\.\d{2})/)?.[1];
    this.check("I4", "saved statement ties to A/R and attaches one open invoice",
      [fixed(ar - unapplied), 1], [amount, saved?.files?.filter((f) => f.name.endsWith(".pdf")).length], opKey(op.name), opKey(op.name, "settles"));
    const before = await effects(this.w);
    const repeated = await draft();
    this.check("I10", "statement replay keeps the same draft and effects", [first.draftId, true],
      [planned(repeated) && repeated.draftId, isDeepStrictEqual(before, await effects(this.w))], opKey(op.name, "settles"));
  }
  async wc(a: Extract<Act, { kind: "wc" }>) {
    const jobId = this.card(a.job).jobId, changed = bo["backoffice.correct_wc"];
    const wc = bo["ats.wc_hours"], window = { jobId, from: a.end, through: a.end };
    const report = () => this.plan(wc, { weekEnding: a.end }, "exported");
    const amount = (rows: readonly (readonly (string | null)[])[], code: string) =>
      rows.filter((r) => r[1] === code).reduce((sum, r) => sum + (r.slice(7, 11).reduce((n, v) => n + O.cents(v || "0"), 0n)), 0n);
    const before = (await report()).rows;
    await this.plan(ao["ats.edit_job"], { id: jobId, kind: "job", seen: { wc_class_code: "8810" },
      to: { wc_class_code: "5403" }, changeId: this.press() }, "edited");
    const preview = bo["backoffice.preview_wc_correction"];
    const quote = await this.plan(preview, window, "listed");
    this.check("I8", "WC correction selects one paid week", ["5403", 1, ["8810"]],
      [quote.code, quote.count, quote.fromCodes], opKey(preview.name));
    const corrected = await this.plan(changed, { ...window, code: quote.code, reason: "Change fixture class",
      changeId: this.press() }, "edited", "replay");
    this.check("I8", "WC correction commits one historical week", 1, corrected.corrected, opKey(changed.name));
    const after = (await report()).rows;
    const wage = O.payroll(this.work(a.end, [this.job(a.job)]).work, a.end).gross;
    this.check("I8", "WC reclassification conserves wages", [fixed(wage), "0.00", fixed(wage)],
      [fixed(amount(before, "8810")), fixed(amount(after, "8810")), fixed(amount(after, "5403"))], opKey(wc.name));
  }

  payTarget(client: string, end: string) { return { companyId: must(this.clients.get(client), client), weekEnding: end }; }
  /** This worker's sick leave bank after every approved week, or nothing when the workload does not track one. */
  sickWeeks(worker: Workload["workers"][number]) {
    if (!worker.sick) return undefined;
    const jobs = new Set((this.jobsByWorker.get(worker.id) ?? []).map((j) => j.id));
    const sheets = [...this.sheets.values()].filter((s) => s.approved && jobs.has(s.job));
    const days = sheets.flatMap((s) => [
      ...s.days.map((hours, i) => ({ date: O.nextDay(s.end, i - 6), worked: O.q(hours), sick: O.q(0) })),
      ...(s.leave ?? []).filter((l) => l.origin === "sick").map((l) => ({ date: l.date, worked: O.q(0), sick: O.q(l.hours) })),
    ]);
    const annual = worker.sick.place === "NY" ? this.workload.sickSize === "100+" ? "56" : "40" : null;
    return O.sickBank(days, this.sickChanges.get(worker.id) ?? [], worker.sick.opening, annual,
      [...new Set(sheets.map((s) => s.end))]);
  }
  /** The bank the product shows on a quote or a stub, wherever that place keeps it. */
  shownSick(row: { sickBalanceHours?: string | null; sickLeave?: { balance: string } } | null | undefined) {
    return row?.sickLeave?.balance ?? row?.sickBalanceHours ?? null;
  }
  pieces(worker: Workload["workers"][number], end: string) {
    const jobs = (this.jobsByWorker.get(worker.id) ?? []).filter((j) => !j.vendor);
    const weeks = this.workload.biweeklyAnchor ? [O.nextDay(end, -7), end] : [end];
    const weeklyWork = weeks.map((week) => ({ ...this.work(week, jobs), week }));
    const bonuses = weeklyWork.flatMap((week) => week.datedBonuses);
    const bank = this.sickWeeks(worker);
    return weeklyWork.map(({ week, work, bonus, production, datedBonuses, reimburse, leave: asked }) => {
      const leave = bank?.get(week)?.paid === false ? 0n : asked;
      const salary = jobs.find((j) => j.unit === "week");
      const earnedBonus = O.plus(O.minus(O.q(bonus), O.sum(datedBonuses.map((b) => b.bonus))),
        O.sum(bonuses.filter((b) => b.from <= week && week <= b.end).map((b) => O.divided(b.bonus, O.q(2)))));
      return { ...O.payroll(work, week, { bonus, earnedBonus, production, reimburse, leave, contractor: worker.contractor,
        mealCount: this.meals.get(`${worker.id}/${week}`)?.size,
        ...(salary ? { fixedWeekPay: { amount: salary.pay, covers: "40", exempt: salary.exempt } } : {}),
      }), reimburse, leave };
    });
  }

  async meal(a: Extract<Act, { kind: "meal" }>) {
    const job = this.job(a.job), target = this.payTarget(job.client, a.end), personId = this.people.get(job.worker);
    const run = await this.plan(bo["backoffice.pay_run"], target);
    const found = run.findings.flat().filter((f) =>
      f.personId === personId && f.meal && f.meal.kind === (a.rest ? "rest_premium" : undefined) && f.meal.workday === a.day);
    const op = bo["backoffice.confirm_meal"];
    if (!this.check("I1", `missed CA ${a.rest ? "rest break" : "meal"} produces one dated confirmation offer`, 1, found.length, opKey("backoffice.pay_run")))
      return;
    const { workday, employerKey } = found[0]!.meal!;
    const meal = { workday, employerKey, personId: must(personId, job.worker), ...(a.rest && { kind: "rest_premium" }) };
    const settled = await this.plan(op, { ...target, meal, confirmed: !a.waive }, "confirmed", a.mode);
    this.check("I1", "confirmed missed meal retains the local workday", [!a.waive, a.day], [settled.confirmed, settled.meal.workday], opKey(op.name));
    const key = `${job.worker}/${a.end}`, days = this.meals.get(key) ?? new Set<string>();
    const owed = a.rest ? `${a.day}/rest` : a.day;
    if (a.waive) days.delete(owed); else days.add(owed);
    this.meals.set(key, days);
  }

  async payroll(a: Extract<Act, { kind: "pay" }>) {
    const target = this.payTarget(a.client, a.end);
    const op = bo["backoffice.pay_run"], issue = bo["backoffice.issue_paychecks"];
    const offCycle = a.written && { personId: must(this.people.get(a.written), a.written), employerFein: this.firms.get(this.person(a.written).employer) ?? null,
      earnings: "regular", manual: true };
    const ask = { ...target, ...(a.payDate ? { payDate: a.payDate } : {}), ...(offCycle && { offCycle }) };
    const run = await this.plan(op, ask);
    const biweekly = this.workload.biweeklyAnchor !== undefined;
    const weeks = biweekly ? [O.nextDay(a.end, -7), a.end] : [a.end];
    const periodStart = O.nextDay(weeks[0]!, -6), periodEnd = O.nextDay(a.end, 1);
    const payDate = a.payDate ?? run.issue?.payDate ?? this.today();
    this.check("I12", "fixed workweek/pay-period span", [biweekly ? "biweekly" : "weekly", periodStart, a.end],
      [run.frequency, run.weekStart, run.weekEnding], opKey(op.name));
    const people = new Set((this.jobsByClient.get(a.client) ?? []).filter((j) => !j.vendor && (!a.written || j.worker === a.written) &&
      !this.onHold.has(`${j.worker}/${a.end}`)).map((j) => j.worker));
    const due = [...people].flatMap((name) => {
      const worker = this.person(name);
      const jobs = (this.jobsByWorker.get(worker.id) ?? []).filter((j) => !j.vendor);
      const pieces = this.pieces(worker, a.end);
      const paid = (this.checksByWorker.get(worker.id) ?? []).filter((p) => p.end === a.end && !p.voided);
      const alreadyPaid = paid.reduce((sum, p) => sum + p.draftGross, 0n);
      const exact = O.minus(O.sum(pieces.map((p) => p.exact)), O.q(fixed(alreadyPaid)));
      const gross = O.cents(exact);
      const ceiling = pieces.every((p) => p.ceiling !== null)
        ? pieces.reduce((n, p) => n + p.ceiling!, 0n) - alreadyPaid : null;
      const hours = O.minus(O.sum(pieces.map((p) => p.hours)), O.sum(paid.map((p) => p.hours)));
      const reimburse = pieces.reduce((sum, p) => sum + p.reimburse, 0n) - paid.reduce((sum, p) => sum + p.reimburse, 0n);
      const plain = !biweekly && !paid.length && jobs.length === 1 && (!jobs[0]!.unit || jobs[0]!.unit === "hour");
      const decision = this.recoveries.get(worker.id);
      const recovery = decision && decision.sourceEnd < a.end && O.quarterOf(decision.sourcePayDate) === O.quarterOf(payDate) &&
        O.quarterOf(payDate) === O.quarterOf(this.today())
        ? O.recoverable(gross, hours, decision.limit, decision.balance) : 0n;
      return gross > 0n ? [{ worker, exact, ceiling, hours, reimburse, classified: plain ? pieces[0] : undefined, decision, recovery }] : [];
    });
    this.check("I1", "worker count in pay quote", due.length, run.checks.length, opKey(op.name));
    const quoted = new Map(run.checks.map((p) => [p.personId, p]));
    for (const { worker, exact, ceiling, classified, decision, recovery } of due) {
      const line = quoted.get(this.people.get(worker.id)!);
      this.gross(`gross quote: ${worker.id}`, O.minus(exact, O.q(fixed(recovery))), ceiling === null ? null : ceiling - recovery,
        line ? O.cents(line.grossUsd) : null, opKey(op.name));
      if (line && decision) this.check("I5", `authorized payroll recovery: ${worker.id}`, fixed(recovery),
        fixed((line.overpaymentProposals ?? []).reduce((n, line) => n - O.cents(line.amount), 0n)), opKey(op.name));
      if (classified && line) this.check("I1", `regular/OT hours: ${worker.id}`,
        [O.qty(classified.regular), O.qty(O.plus(classified.overtime, classified.double))],
        [O.qty(O.q(line.hours.regular)), O.qty(O.q(line.hours.overtime))], opKey(op.name));
    }
    for (const { worker } of due) {
      const bank = this.sickWeeks(worker)?.get(a.end);
      if (!bank) continue;
      const personId = this.people.get(worker.id), line = quoted.get(personId!);
      this.check("I6", `sick leave bank: ${worker.id}`, bank.balance, this.shownSick(line), opKey(op.name));
      this.check("I6", `unfunded sick leave is held: ${worker.id}`, !bank.paid,
        run.held.flat().some((h) => h.personId === personId && /sick/i.test(h.reason)), opKey(op.name));
    }
    if (run.checks.length === 0 || !run.issue) {
      this.check("I5", "pay act has checks and an issue offer", { checks: true, offer: true, held: [] },
        { checks: run.checks.length > 0, offer: Boolean(run.issue), held: run.held.flat().map((h) => h.reason) }, opKey(op.name));
      return;
    }
    const input = { ...run.issue, changeId: this.press(),
      ...(a.payDate ? { confirmed: true } : {}), ...(a.mode === "stale" ? { seen: "0".repeat(64) } : {}) };
    if (a.mode === "stale" || a.expect && a.expect !== "issued") {
      await this.call(issue, input, a.expect ?? "conflict", a.mode);
      return;
    }
    const previouslyIssued = [...people].flatMap((name) => (this.checksByWorker.get(name) ?? [])
      .filter((p) => p.end === a.end).map((p) => p.id));
    const priorRows = () => this.w.admin`select id::text, to_jsonb(paycheck) as body from paycheck
      where id = any(${previouslyIssued}::uuid[]) order by id`;
    const before = previouslyIssued.length ? await priorRows() : [];
    const result = await this.plan(issue, input, "issued", a.mode);
    if (previouslyIssued.length)
      this.check("I6", "prior paycheck stays unchanged during supplemental issue", before, await priorRows());
    const saved = await this.w.admin<{ id: string; person: string; gross: string; start: string; end: string; pay_date: string; lines: string; hours: string; contractor: boolean }[]>`
      select p.id::text, p.person_id::text as person, p.gross::text, p.pay_date::text, p.period_start::text as start, p.period_end::text as end,
        coalesce(sum(l.amount) filter (where l.kind not in ('tax','deduction','oncost')), 0)::text as lines,
        coalesce(sum((l.data->>'quantity')::numeric) filter (where l.code in ('regular','overtime','double_time','itemized_overtime','day','salary')), 0)::text as hours,
        coalesce(bool_and(l.code = 'regular' and coalesce(l.data->>'multiple','1') in ('1','1.0','1.00'))
          filter (where l.code in ('regular','overtime','double_time','itemized_overtime')), false) as contractor
      from paycheck p left join line l on l.paycheck_id = p.id where p.id = any(${result.paycheckIds}::uuid[]) group by p.id`;
    const payId = opKey(issue.name);
    this.check("I6", "saved check count", due.length, saved.length, payId);
    const savedByPerson = new Map(saved.map((r) => [r.person, r]));
    for (const p of due) {
      const row = savedByPerson.get(this.people.get(p.worker.id)!);
      const draftGross = this.gross(`saved gross: ${p.worker.id}`, p.exact, p.ceiling, row ? O.cents(row.gross) : null, payId);
      if (!row) continue;
      const offered = quoted.get(row.person);
      // The quote already takes back an agreed overpayment; the draft does when its tax settles.
      this.check("I10", `paycheck preview equals the issued paycheck: ${p.worker.id}`,
        offered ? fixed(O.cents(offered.grossUsd) + p.recovery) : null, fixed(O.cents(row.gross)));
      const { decision, recovery } = p;
      if (decision) decision.balance -= recovery;
      if (!(this.jobsByWorker.get(p.worker.id) ?? []).some((j) => j.exempt))
        this.check("I6", `paid hours: ${p.worker.id}`, O.qty(p.hours), O.qty(O.q(row.hours)), payId);
      this.check("I1", `check line sum: ${p.worker.id}`, fixed(O.cents(row.gross)), fixed(O.cents(row.lines)), payId);
      if (p.worker.contractor) this.check("I1", "1099 straight-time lines", true, row.contractor, payId);
      this.check("I12", "saved pay date and period", [payDate, periodStart, periodEnd], [row.pay_date, row.start, row.end]);
      const prior = (this.checksByWorker.get(p.worker.id) ?? []).filter((c) => !c.voided);
      const taken = (rows: Check[]) => rows.reduce((n, c) => n + c.withheld, 0n);
      const d = p.worker.deduction;
      const net = O.netPay(draftGross, p.worker.contractor ? 0n : MOCK_TAX, d ? [{
        // One installment a week. A second check for the same week owes only what the first did not take.
        installment: O.cents(d.installment) - taken(prior.filter((c) => c.end === a.end)), cap: d.cap ? O.cents(d.cap) : undefined, taken: taken(prior),
        annualCap: d.annual ? O.cents(d.annual) : undefined, takenThisYear: taken(prior.filter((c) => c.payDate.slice(0, 4) === payDate.slice(0, 4))),
      }] : [], recovery, this.givingBack.get(p.worker.id));
      const back = this.givingBack.get(p.worker.id) ?? 0n;
      this.givingBack.delete(p.worker.id);
      const check = { id: row.id, worker: p.worker.id, client: a.client, end: a.end, payDate,
        draftGross, gross: draftGross - recovery, hours: p.hours, reimburse: p.reimburse,
        net: net.net, withheld: (net.holds[0] ?? 0n) - back, recovery, held: net.held, ...(a.written && { written: true as const }), ...(recovery && decision ? { source: decision.sourceEnd } : {}) };
      if ((this.checksByWorker.get(p.worker.id) ?? []).some((c) => c.end === a.end && c.voided && c.locked)) this.sometimes("void_and_reissue");
      if (a.end.slice(0, 4) !== payDate.slice(0, 4)) this.sometimes("year_boundary_redate_or_rollover");
      this.checks.push(check);
      this.checksById.set(check.id, check);
      addTo(this.checksByWorker, p.worker.id, check);
    }
  }
  async tax(a: Extract<Act, { kind: "tax" }>) {
    const due = () => this.w.count`run where kind = 'pay_tax' and status in ('requested', 'running')
      and due_at <= date_trunc('milliseconds', clock_timestamp())`;
    const limit = Math.max(6, this.checks.length + 4);
    for (let tries = 0; ; tries++) {
      if (tries >= limit) {
        const stuck = await this.w.admin`select status, count(*)::int from run where kind = 'pay_tax'
          and due_at <= clock_timestamp() group by status order by status`;
        throw new ProductFault(`run.pay_tax: due jobs did not drain after ${tries} beats: ${JSON.stringify(stuck)}`);
      }
      await this.timed("run.pay_tax", () => this.w.tick(0));
      if (a.retry || a.calls !== undefined || await due() === 0) break;
    }
    const calls = this.vertex(TAX);
    if (a.calls !== undefined) this.check("I5", "Vertex retry calls (mock)", a.calls, calls);
    if (a.retry) {
      const [job] = await this.w.admin<{ due_at: Date }[]>`select due_at from run where kind = 'pay_tax'`;
      this.check("I5", "Vertex retry delay (mock)", 1800, job ? (job.due_at.getTime() - this.w.clock.now().getTime()) / 1000 : null);
    }
    const pending = this.checks.filter((c) => !c.voided && !c.taxed);
    const saved = await this.w.admin<{ id: string; net: string | null; gross: string; taxed: boolean; deductions: string; recovery: string }[]>`
      select id::text, net::text, gross::text, coalesce(jsonb_typeof(data->'taxes') = 'array', false) as taxed,
        coalesce((select sum((d->>'amount_usd')::numeric) from jsonb_array_elements(coalesce(data->'deductions','[]')) d), 0)::text as deductions,
        coalesce((select sum(l.amount) from line l where l.paycheck_id = paycheck.id and l.code = 'overpayment_recovery'), 0)::text as recovery
      from paycheck where id = any(${pending.map((x) => x.id)}::uuid[])`;
    const byId = new Map(saved.map((s) => [s.id, s]));
    for (const x of pending) {
      const row = must(byId.get(x.id), "paycheck in tax settle");
      const contractor = this.person(x.worker).contractor;
      if (a.retry || (a.calls ?? 2) === 1) {
        this.check("I5", "check pending before mock retry", false, row.taxed);
        continue;
      }
      const route = opKey("run.pay_tax", "routes");
      if (x.held) {
        const [hold] = await this.w.admin<{ text: string }[]>`select data::text as text from run
          where kind = 'pay_tax' and data::text like ${`%${x.id}%`} order by id desc limit 1`;
        this.check("I5", `negative-net check held: ${x.worker}`, [false, true],
          [row.taxed, /exceeds wages|too little pay/i.test(hold?.text ?? "")], route);
        continue;
      }
      const grossOK = this.check("I5", `settled gross: ${x.worker}`, fixed(x.gross), fixed(O.cents(row.gross)));
      const savedOK = this.check("I5", `mock tax settlement saved: ${x.worker}`, true, row.taxed);
      const netOK = this.check("I5", `net after mock tax and capped deductions: ${x.worker}`, [fixed(x.net), fixed(x.withheld)],
        [row.net === null ? null : fixed(O.cents(row.net)), fixed(O.cents(row.deductions))]);
      const recoveryOK = !x.recovery || this.check("I5", `recovery in settled earnings and net: ${x.worker}`,
        [fixed(-x.recovery), fixed(x.gross), fixed(x.net)], [fixed(O.cents(row.recovery)), fixed(O.cents(row.gross)), row.net],
        opKey(bo["backoffice.resolve_overpayment"].name));
      const reconciled = grossOK && savedOK && netOK && recoveryOK;
      if (!reconciled || calls) this.mark(route, reconciled ? "PROVEN" : "FAIL");
      x.taxed = row.taxed;
      if (contractor && this.workload.workers.every((p) => p.contractor))
        this.check("I5", "1099 does not call W-2 tax", 0, calls);
    }
  }
  async lock(a: Extract<Act, { kind: "lock" }>) {
    const target = this.payTarget(a.client, a.end);
    const run = await this.plan(bo["backoffice.pay_run"], target);
    const exhausted = a.expect === "ach_file_id_exhausted";
    const written = a.written && must(this.checks.findLast((c) => c.worker === a.written!.worker && c.end === a.end && c.written && !c.voided), "check already written");
    const offer = run.lockOffers.find((v) => !v.late && !!v.manual === !!written && (!written || v.paycheckIds.includes(written.id)) && (!a.ach || !v.paper || exhausted));
    if (!offer) throw new ProductFault(`backoffice.lock_paychecks: no offer: ${JSON.stringify(run.taxFindings)}`);
    const changeId = this.press();
    const input = {
      ...target, changeId, paycheckIds: offer.paycheckIds, seen: offer.seen, ...(!a.ach && !written && { paper: true }),
      ...(written && { manual: { checkNumber: a.written!.number, netUsd: fixed(written.net) } }),
    };
    if (written) for (const [label, wrong] of [["a cent more than the net pay", { manual: { checkNumber: a.written!.number, netUsd: fixed(written.net + 1n) } }],
      ["no check number", { manual: undefined, paper: true }]] as const)
      await this.denied(bo["backoffice.lock_paychecks"], { ...input, ...wrong, changeId: this.press() }, "conflict", { label: `a check already written, recorded with ${label}`, invariant: "I5" });
    if (exhausted) {
      const op = bo["backoffice.lock_paychecks"];
      const files = await this.w.admin<{ modifier: string }[]>`
        select data->>'modifier' as modifier from run
        where workspace_id = ${this.w.workspaceId}::uuid and kind = 'ach_prepare' and data->>'modifier' is not null`;
      this.check("I9", "bank file modifier pool saturates at 36 unique locks",
        sorted([...O.BANK_FILE_MODIFIERS]), sorted(files.map((f) => f.modifier)), opKey(op.name));
      this.check("I9", "exhaustion offers paper only", [true, true], [offer.paper, !!offer.filesUsed], opKey(op.name));
      await this.call(op, input, a.expect);
      return;
    }
    const result = await this.plan(bo["backoffice.lock_paychecks"], input, "locked", a.mode);
    if (a.ach) this.achIds.set(`${a.client}/${a.end}`, changeId);
    const justLocked = result.lockedIds.flatMap((id) => this.checksById.get(id) ?? []);
    this.check("I6", "lock conserves offered paycheck IDs", sorted(offer.paycheckIds), sorted(result.lockedIds));
    if (written) {
      const paid = await this.w.admin<{ amount: string; number: string; day: string }[]>`select amount::text, data->>'check_number' as number, paid_on::text as day
        from payment where paycheck_id = ${written.id}::uuid`;
      this.check("I5", "the check already written is recorded once, on its own date, and pays the net", [[fixed(written.net), a.written!.number, written.payDate]],
        paid.map((p) => [fixed(O.cents(p.amount)), p.number, p.day]), opKey(bo["backoffice.lock_paychecks"].name), opKey(bo["backoffice.issue_paychecks"].name));
      Object.assign(written, { paidOut: true, number: a.written!.number });
    }
    if (a.ach && offer.filesUsed) this.check("I9", "ACH file modifier available", "modifier available", offer.filesUsed);
    for (const c of justLocked) {
      if (!c.locked) this.payrollPosting(c, this.today(), 1n);
      c.locked = true;
      c.opening = this.openings.get(c.worker);
    }
    for (const c of justLocked) {
      const bank = this.sickWeeks(this.person(c.worker))?.get(c.end);
      if (!bank) continue;
      const { paid } = await this.plan(bo["backoffice.pay_run"], target);
      this.check("I6", `sick leave bank on the stub: ${c.worker}`, bank.balance,
        this.shownSick(paid.find((p) => p.id === c.id)?.stub), opKey("backoffice.pay_run"));
    }
    if (this.workload.acts.some((act) => act.kind === "register")) {
      const locked = await this.plan(bo["backoffice.pay_run"], target);
      for (const c of justLocked) {
        const ytd = this.registerModel((this.checksByWorker.get(c.worker) ?? []).filter((x) => x.locked), c.payDate, "ytd");
        this.check("I12", `stub YTD gross: ${c.worker}`, fixed(ytd.gross),
          locked.paid.find((p) => p.id === c.id)?.stub?.ytdGrossUsd ?? null, opKey(bo["backoffice.pay_run"].name));
      }
    }
  }
  /** Money a worker paid back outside payroll, or, below zero, that the firm paid out again. */
  outsideRepaid(worker: string, amount: bigint) {
    addTo(this.outside, this.person(worker).employer, { day: this.today(), amount });
    this.post(this.today(), "Cash", "Wages", amount);
  }
  payrollPosting(c: Check, day: string, sign: bigint) {
    const contractor = !!this.person(c.worker).contractor;
    const employeeTax = contractor ? 0n : MOCK_TAX, employerTax = contractor ? 0n : MOCK_EMPLOYER_TAX;
    for (const [account, delta] of [
      [contractor ? "Contractors" : "Wages", c.gross - c.reimburse], ["Reimbursements", c.reimburse],
      ["Employer tax", employerTax], ["Payroll tax", -(employeeTax + employerTax)],
      ["Deductions", -c.withheld], ["Net pay", -c.net],
    ] as const) this.postings.push({ day, account, delta: sign * delta });
  }
  registerModel(checks: readonly Check[], day: string, period: "quarter" | "year" | "ytd", firm?: string) {
    const expected = O.payDateTotals(checks, day, period);
    const people = firm === undefined ? new Set(checks.map((c) => c.worker)) :
      [...this.openings.keys()].filter((worker) => this.person(worker).employer === firm);
    for (const worker of people) {
      const open = this.openings.get(worker);
      if (!open || open.day.slice(0, 4) !== day.slice(0, 4) ||
        (period === "quarter" && O.quarterOf(open.day) !== O.quarterOf(day)) ||
        (period === "ytd" && open.day > day)) continue;
      expected.gross += open.gross;
      expected.net += open.net;
    }
    return expected;
  }
  async ach(a: Extract<Act, { kind: "ach" }>) {
    const route = O.capability("backoffice", "routes", "run.ach_prepare"), lane = O.capability("backoffice", "lanes", "ach");
    const runId = this.achIds.get(`${a.client}/${a.end}`);
    if (!runId) { this.blockedActs.push({ step: this.step, cause: "no ACH lock" }); return; }
    const show = () => this.plan(bo["backoffice.pay_run"], this.payTarget(a.client, a.end));
    const find = async () => (await show()).register.achFiles.find((f) => f.runId === runId);
    let file: Awaited<ReturnType<typeof find>>;
    for (let i = 0; i < 8 && !file; i++) {
      await this.timed("run.ach_prepare", () => this.w.tick(0));
      file = await find();
    }
    const [meta] = await this.w.admin<{ status: string; file: string | null; failure: string | null }[]>`
      select status, data->>'blob_key' as file, data->>'failure' as failure from run where request_key = ${runId}`;
    const bytes = meta?.file ? this.files.stored.get(meta.file) : null;
    if (!file || !bytes) {
      this.check("I9", "locked ACH produces a file", { visible: true, bytes: true, status: "done", failure: null },
        { visible: !!file, bytes: !!bytes, status: meta?.status ?? null, failure: meta?.failure ?? null }, route, lane);
      return;
    }
    const text = new TextDecoder().decode(bytes);
    this.check("I9", "NACHA file rules N01-N38", [], O.validateNachaFile(text).violations, route, lane);
    let parsed: ReturnType<typeof O.nacha>;
    try { parsed = O.nacha(text); }
    catch (error) { this.check("I9", "NACHA records and controls", "valid ACH", String(error), route, lane); return; }
    const deposits = parsed.batches.flatMap((batch) => batch.entries).filter((e) => e.amount > 0n);
    const day = O.bankDate(a.payDate, a.prepared, 1);
    this.check("I9", "effective Federal Reserve banking day", [day], [...new Set(parsed.batches.map((b) => b.effective))], route, lane);
    // The workload says which file this must be: a $0.00 test of each account, or the pay itself. The file never decides.
    // The main account is checking and the split one is savings, as setup saved them.
    const deposit = (bank: NonNullable<ReturnType<Simulation["person"]>["bank"]>, net: bigint | null) => {
      const split = bank.split ? O.cents(bank.split) : 0n;
      return [O.achDeposit("checking", bank.routing ?? ROUTING, bank.account, net === null ? null : net - split),
        ...(split ? [O.achDeposit("savings", ROUTING, "0002222", net === null ? null : split)] : [])];
    };
    const expected = a.prenote ? (this.jobsByClient.get(a.client) ?? []).flatMap(({ worker }) => {
      const bank = this.person(worker).bank;
      return bank ? deposit(bank, null) : [];
    }) : this.checks.filter((c) => c.end === a.end && c.client === a.client && c.locked && !c.voided).flatMap((c) => {
      const bank = this.person(c.worker).bank;
      return bank ? deposit(bank, c.net) : [];
    });
    this.check("I9", a.prenote ? "prenote amounts and accounts" : "direct deposits by bank and account", sorted(expected.map(O.achLine)),
      sorted(O.achEntries(parsed).map(O.achLine)), route, lane);
    // The hash a bank adds up again: the first eight digits of every routing number, from the fixture and not the file.
    this.check("I9", "NACHA entry hash and credit total",
      [String(expected.reduce((n, e) => n + BigInt(e.routing.slice(0, 8)), 0n) % 10_000_000_000n), fixed(expected.reduce((n, e) => n + e.amount, 0n))],
      [String(parsed.hash), fixed(parsed.credit)], route, lane);
    if (!a.prenote && !a.voidFile && !a.returned && !a.sent) return;
    const input = { runId };
    const download = bo["backoffice.download_ach"], settle = backoffice.settles["backoffice.download_ach"];
    const read = await this.timed(download.name, () => this.w.through(download, settle, input, STEVE));
    if (wordOf(read) !== "ready") throw new ProductFault(`${download.name}: ${JSON.stringify(read)}`);
    this.check("I9", "downloaded bank file is the checked file, byte for byte", digest(bytes),
      planned(read) && "file" in read ? digest(read.file) : null, opKey(download.name), opKey(download.name, "settles"));
    await this.plan(bo["backoffice.mark_ach_sent"], { runId, changeId: this.press() }, "edited", "replay");
    if (a.voidFile) {
      const active = async () => (await this.plan(bo["backoffice.pay_run"], this.payTarget(a.client, a.end)))
        .register.achFiles.find((f) => f.runId === runId);
      const sent = await active();
      if (!sent?.undoSentOffer) throw new ProductFault("backoffice.undo_ach_sent: no offer");
      await this.plan(bo["backoffice.undo_ach_sent"], { ...sent.undoSentOffer, changeId: this.press() }, "edited", "replay");
      const undone = await active();
      if (!undone?.voidOffer) throw new ProductFault("backoffice.void_ach: no offer after undo");
      this.check("I9", "a file marked not sent can no longer be undone", null, undone.undoSentOffer ?? null, opKey("backoffice.undo_ach_sent"));
      await this.plan(bo["backoffice.void_ach"], undone.voidOffer, "edited", "replay");
      const { paid } = await show();
      const owed = this.checks.filter((c) => c.end === a.end && c.client === a.client && c.locked && !c.voided);
      this.check("I9", "a voided bank file leaves its paychecks unpaid", owed.map((c) => [c.id, fixed(c.net)]),
        owed.map((c) => [c.id, paid.find((p) => p.id === c.id)?.owedUsd ?? null]), opKey("backoffice.void_ach"));
      return;
    }
    if (!a.prenote) {
      const { paid } = await show(), sent = this.checks.filter((c) => c.end === a.end && c.client === a.client && c.locked && !c.voided && this.person(c.worker).bank);
      this.check("I9", "a deposit marked sent leaves nothing owed", sent.map((c) => [c.id, "0.00"]),
        sent.map((c) => [c.id, paid.find((p) => p.id === c.id)?.owedUsd ?? null]), opKey("backoffice.mark_ach_sent"));
      for (const c of sent) {
        if (c.returned && !a.returned) { this.sometimes("ach_return_and_reissue"); this.sometimes("corrected_bank_retry"); }
        c.paidOut = !a.returned;
        if (a.returned) c.returned = true;
      }
    }
    if (a.prenote) this.sometimes("bank_test_before_money");
    if (!a.returned || !deposits.length) return;
    const entry = must(deposits.find((p) => p.account === "0002222") ?? deposits[0], "ACH deposit");
    const op = bo["backoffice.reverse_payment"];
    await this.plan(op, { kind: "returned", runId, workerId: entry.worker, returnedOn: this.today(),
      reason: `${a.code ?? "R01"} fixture return`, changeId: this.press() }, "edited", "replay");
    const [saved] = await this.w.admin<{ amount: string }[]>`
      select amount::text from payment where parent_id is null and kind = 'ach_return' order by id desc limit 1`;
    this.check("I9", "NSF reverses only returned entry", fixed(-entry.amount), saved?.amount ?? null, opKey(op.name));
  }
  async vendor(a: Extract<Act, { kind: "vendor" }>) {
    const invoice = must(this.bills.get(a.invoice), a.invoice), companyId = this.clients.get(a.company);
    const op = bo["backoffice.vendor_bills"], issue = bo["backoffice.issue_vendor_bills"];
    const terms = this.workload.clients.find((c) => c.id === a.company)?.vendorTerms ?? 0;
    const fixedTerms = this.workload.clients.find((c) => c.id === a.company)?.fixedVendorTerms;
    const vendorKey = `${a.company}/${a.end}`;
    const { work, bonus } = this.work(a.end, this.workload.jobs.filter((j) => j.vendor === a.company));
    const amount = O.payroll(work, a.end, { bonus }).gross;
    const all = () => this.plan(op, {});
    let bills = (await all()).rows.filter((b) => b.companyId === companyId && b.weekEnding === a.end);
    if (a.issue) {
      await this.plan(issue, { billIds: bills.map((b) => b.id), changeId: this.press() }, "issued", a.mode);
      this.vendorIssued.set(vendorKey, this.today());
      this.post(this.today(), "Vendor cost", "AP", amount);
      bills = (await all()).rows.filter((b) => b.companyId === companyId && b.weekEnding === a.end);
    }
    this.check("I7", "pending vendor AP and cash-triggered due date",
      [[fixed(amount), fixedTerms ? O.nextDay(this.vendorIssued.get(vendorKey)!, terms) : O.vendorDue(invoice.amounts, terms)]],
      bills.map((b) => [b.amount, b.dueOn]), opKey(op.name), ...(a.issue ? [opKey(issue.name)] : []));
    if (a.pay) {
      this.vendorPaid = bills.map((b) => b.id);
      await this.plan(bo["backoffice.pay_vendor_bills"], { companyId, billIds: bills.map((b) => b.id),
        paidOn: this.today(), reference: "Fixture ACH", changeId: this.press() }, "paid", a.mode);
      this.post(this.today(), "AP", "Cash", amount);
      this.check("I7", "vendor AP after payment", [], (await all()).rows.filter((b) => b.companyId === companyId && b.weekEnding === a.end),
        opKey("backoffice.pay_vendor_bills"));
    }
  }
  async run(a: Act) {
    this.turn = a.kind;
    this.peakSampledRss = Math.max(this.peakSampledRss, process.memoryUsage.rss());
    if (a.at) await this.jump(a.at);
    const missing = [
      "invoice" in a && a.invoice && !this.bills.has(a.invoice) ? a.invoice : null,
      "receipt" in a && !this.receipts.has(a.receipt) ? a.receipt : null,
      ...(a.kind === "receipt" ? (a.allocations ?? []).filter((v) => !this.bills.has(v.invoice)).map((v) => v.invoice) : []),
      ...(a.kind === "attack" ? (a.invoices ?? []).filter((v) => !this.bills.has(v)) : []),
    ].filter(Boolean);
    if (missing.length) {
      this.blockedActs.push({ step: this.step, cause: `missing prerequisite: ${missing.join(", ")}` });
      return;
    }
    switch (a.kind) {
      case "record": return this.record(a);
      case "csv-hours": return this.importHours(a);
      case "reject-hours": {
        const days = [a.hours, "0", "0", "0", "0", "0", "0"];
        await this.call(ao["ats.record_hours"], { applicationId: this.card(a.job).id, changeId: this.press(),
          hours: { previousId: this.newest.get(a.job) ?? null, weekEnding: a.end, days } }, "invalid_input");
        return;
      }
      case "punch": return this.punch(a);
      case "approve": {
        const jobs = a.jobs.filter((j) => this.sheets.has(`${j}/${a.end}`));
        if (jobs.length !== a.jobs.length)
          this.blockedActs.push({ step: this.step, cause: `missing revisions: ${a.jobs.filter((j) => !jobs.includes(j)).join(", ")}` });
        if (jobs.length) await this.approve({ ...a, jobs });
        return;
      }
      case "question": return this.question(a);
      case "attendance": return this.attendance(a);
      case "call-off": return this.callOff(a);
      case "separate": await this.separate(a); this.sometimes("termination"); break;
      case "opening": return this.opening(a);
      case "w4": return this.w4(a);
      case "i9": return this.i9(a);
      case "job-premium": case "move-site": case "rate": return this.edit(a);
      case "bill": return this.bill(a);
      case "fee": return this.fee(a);
      case "receipt": case "undo-receipt": case "credit": case "writeoff": case "refund": return this.money(a);
      case "export": return this.export(a);
      case "aging": return this.aging(a);
      case "review-week": return this.reviewWeek(a);
      case "wc": return this.wc(a);
      case "meal": return this.meal(a);
      case "pay": return this.payroll(a);
      case "redate": case "discard": {
        const current = () => this.checks.findLast((c) =>
          c.worker === a.worker && c.end === a.end && !c.locked && !c.voided);
        const check = current();
        if (!check) { this.blockedActs.push({ step: this.step, cause: "no unlocked paycheck" }); break; }
        const target = this.payTarget(a.client, a.end);
        if (a.kind === "redate") {
          const op = bo["backoffice.redate_paychecks"];
          const result = await this.plan(op, { ...target, changeId: this.press(), paycheckIds: [check.id],
            payDate: a.payDate }, "redated", a.mode);
          // A repeated press answers "redated" with an empty list, so the new check is looked up by its worker and week instead.
          const rows = await this.w.admin<{ id: string; gross: string; day: string }[]>`select id::text, gross::text, pay_date::text as day
            from paycheck where status = 'draft' and case when ${result.paycheckIds.length > 0} then id = any(${result.paycheckIds}::uuid[])
              else person_id = ${must(this.people.get(a.worker), "worker")}::uuid and period_end = ${O.nextDay(a.end, 1)}::date end`;
          this.check("I12", "redate keeps gross and moves pay date", [{ gross: fixed(check.draftGross), day: a.payDate }],
            rows.map(({ gross, day }) => ({ gross, day })), opKey(op.name));
          check.voided = true;
          if (check.payDate.slice(0, 4) !== a.payDate.slice(0, 4)) this.sometimes("year_boundary_redate_or_rollover");
          if (rows.length === 1) {
            const replacement = { ...check, id: rows[0]!.id, payDate: a.payDate, voided: false, taxed: false };
            this.checks.push(replacement);
            this.checksById.set(replacement.id, replacement);
            addTo(this.checksByWorker, a.worker, replacement);
          }
        } else {
          const op = bo["backoffice.discard_paycheck"];
          await this.plan(op, { ...target, changeId: this.press(), paycheckId: check.id }, "discarded", a.mode);
          check.voided = true;
          const decision = this.recoveries.get(check.worker);
          if (decision) decision.balance += check.recovery;
          this.check("I6", "discarded draft cannot be locked or counted as live", 1,
            await this.w.count`paycheck where id = ${check.id}::uuid and status = 'discarded'`, opKey(op.name));
        }
        break;
      }
      case "tax": return this.tax(a);
      case "lock": return this.lock(a);
      case "paper-check": {
        const paid = a.check ? this.checksById.get(a.check) : this.checks.findLast((c) => c.worker === a.worker && c.end === a.end && c.locked && !c.voided);
        if (!paid) { this.blockedActs.push({ step: this.step, cause: "no locked paper paycheck" }); break; }
        const check = paid, op = bo["backoffice.mark_paycheck_paid_by_check"];
        const handed = { ...this.payTarget(a.client, a.end), paycheckIds: [check.id], checkNumber: a.number };
        // A check that takes money back is only good inside its own quarter. After that the office must say the worker already has it.
        const late = check.recovery > 0n && O.quarterOf(check.payDate) !== O.quarterOf(this.today());
        if (late) await this.denied(op, { ...handed, changeId: this.press() }, "conflict", { label: "a check with a recovery from a closed quarter needs a confirmation" });
        await this.plan(op, { ...handed, ...(late && { handedOver: true }), changeId: this.press() }, "marked", a.mode);
        const [row] = await this.w.admin<{ amount: string }[]>`select sum(amount)::text as amount from payment where paycheck_id = ${check.id}::uuid`;
        check.paidOut = true;
        check.number = a.number;
        if (check.returned) this.sometimes("ach_return_and_reissue");
        this.check("I5", "paper payment equals locked net", fixed(check.net), row?.amount ?? null, opKey(op.name));
        if (a.positivePay) {
          const exportOp = bo["backoffice.download_positive_pay"];
          const { rows } = await this.plan(exportOp, this.payTarget(a.client, a.end), "ready");
          this.check("I5", "positive-pay row", [a.number, check.payDate, check.worker, fixed(check.net), "Issued"],
            rows.find((v) => v[0] === a.number), opKey(exportOp.name));
        }
        break;
      }
      case "recover": {
        const op = bo["backoffice.resolve_overpayment"], target = this.payTarget(a.client, a.end);
        const run = await this.plan(bo["backoffice.pay_run"], target);
        const paid = this.checks.findLast((c) => c.worker === a.worker && c.end === a.end && c.locked && !c.voided);
        if (!paid) { this.blockedActs.push({ step: this.step, cause: "no paid source check" }); break; }
        const person = this.person(a.worker);
        const total = (this.checksByWorker.get(a.worker) ?? []).filter((c) => c.end === a.end && !c.voided).reduce((n, c) => n + c.draftGross, 0n);
        const { exact, ceiling } = this.earned(person.id, a.end);
        const personId = this.people.get(a.worker);
        const offer = run.overpayments.find((p) => p.personId === personId);
        const rounded = ceiling !== null && ceiling !== exact && offer?.amountUsd === fixed(total - ceiling);
        const amount = total - (rounded ? ceiling : exact);
        if (rounded) this.ceilings.push({ invariant: "I5", check: `overpayment: ${a.worker}`, exact: fixed(total - exact), expected: fixed(total - exact),
          actual: fixed(amount), deltaCents: Number(exact - ceiling), step: this.step });
        this.check("I5", "overpaid source week offers recovery, not a second paycheck", [false, fixed(amount)],
          [run.checks.some((c) => c.personId === personId), offer?.amountUsd ?? null], opKey(bo["backoffice.pay_run"].name));
        const recovered = this.checks.filter((c) => c.worker === a.worker && c.source === a.end && c.paidOut && c.payDate <= this.today() && !c.voided)
          .reduce((n, c) => n + c.recovery, 0n);
        if (recovered) this.check("I5", "overpayment left after payroll recovery", fixed(amount - recovered),
          offer?.remainingUsd ?? null, opKey(op.name));
        if (!offer?.sourceVersion) { this.blockedActs.push({ step: this.step, cause: "the overpayment cannot be resolved yet" }); break; }
        const seen = { ...target, personId, employerFein: offer.employerFein, sourceVersion: offer.sourceVersion };
        const choice = a.choice ?? "later_pay";
        // The worker agreed in writing, on paper the office keeps.
        const consent = { consentOn: this.today(), consentRef: "Fixture agreement", consentAttested: true };
        await this.plan(op, { ...seen, choice, ...(a.limit && { limitUsd: a.limit }), ...(choice === "later_pay" && consent), changeId: this.press() }, "edited", a.mode);
        if (choice === "later_pay") {
          this.recoveries.set(a.worker, { sourceEnd: a.end, sourcePayDate: paid.payDate, limit: O.cents(must(a.limit, "recovery limit")), balance: amount });
        } else {
          if (this.recoveries.get(a.worker)?.sourceEnd === a.end) this.recoveries.delete(a.worker);
          this.resolved.add(`${a.worker}/${a.end}`);
          if (choice === "outside") {
            this.outsideRepaid(a.worker, amount);
          }
          const next = (await this.plan(bo["backoffice.pay_run"], target)).overpayments.find((p) => p.personId === personId);
          this.check("I5", "off-payroll resolution leaves no payroll recovery", [choice, "0.00"],
            [next?.choice, next?.remainingUsd], opKey(op.name));
          if (a.repeat) await this.denied(op, { ...seen, choice, changeId: this.press() }, a.repeat);
        }
        break;
      }
      case "ach": return this.ach(a);
      case "vendor": return this.vendor(a);
      case "void": {
        const check = this.checks.findLast((c) => c.worker === a.worker && c.end === a.end && !c.voided);
        if (!check) { this.blockedActs.push({ step: this.step, cause: "no check to void" }); break; }
        await this.plan(bo["backoffice.void_paycheck"], { ...this.payTarget(a.client, a.end),
          paycheckId: check.id, changeId: this.press() }, "voided", a.mode);
        if (check.locked) this.payrollPosting(check, this.today(), -1n);
        check.voided = true;
        check.voidedOn = this.today();
        const decision = this.recoveries.get(check.worker);
        if (decision) decision.balance += check.recovery;
        const reversals = await this.w.admin<{ gross: string; net: string }[]>`
          select gross::text, net::text from paycheck where status = 'reversal' and data->>'voids_id' = ${check.id}`;
        this.check("I6", "void offsets prior gross and net exactly once", [[fixed(-check.gross), fixed(-check.net)]],
          reversals.map(({ gross, net }) => [fixed(O.cents(gross)), fixed(O.cents(net))]), opKey(bo["backoffice.void_paycheck"].name));
        break;
      }
      case "register": {
        const op = bo["backoffice.pay_register"];
        for (const [firm, fein] of this.firms) {
          // Like the ledger: a voided check stays on its pay date, and what takes it back is on the day of the void.
          const rows = this.checks.filter((c) => c.locked && this.person(c.worker).employer === firm).flatMap((c) =>
            c.voidedOn === undefined ? [c] : [{ ...c, voided: false }, { ...c, voided: false, payDate: c.voidedOn, gross: -c.gross, net: -c.net }]);
          const expected = this.registerModel(rows,
            a.end, a.period, firm);
          const result = await this.plan(op, { employer: fein, year: a.end.slice(0, 4),
            quarter: a.period === "quarter" ? O.quarterOf(a.end).at(-1) : null });
          this.check("I12", "register pay-date gross and net", [fixed(expected.gross), fixed(expected.net)],
            [result.totals.grossUsd, result.totals.netUsd], opKey(op.name));
          const cash = (this.outside.get(firm) ?? []).filter(({ day }) =>
            day.slice(0, 4) === a.end.slice(0, 4) && (a.period !== "quarter" || O.quarterOf(day) === O.quarterOf(a.end)));
          this.check("I12", "outside repayments in register do not change taxable wages", fixed(cash.reduce((n, c) => n + c.amount, 0n)),
            result.outsideRepaymentsUsd, opKey(op.name));
        }
        break;
      }
      case "attack": return attacks[a.what](this, a);
      case "start": {
        await this.place(this.job(a.job), a.from);
        this.check("I12", "a backdated start is saved on the day it began", a.from, (await this.w.admin<{ day: string }[]>`select starts_on::text as day
          from placement where application_id = ${this.card(a.job).id}::uuid`)[0]?.day);
        if (a.from < this.today()) this.sometimes("backdated_start");
        return;
      }
      case "swarm": throw new Error("A swarm runs from the test itself");
      case "branch": await branch(this, a); return;
      case "heal": return transitionToLivenessMode([this], (at) => this.jump(at, [this]));
      case "certified": {
        const op = bo["backoffice.report"], job = this.job(a.job);
        const row = await this.plan(op, { view: "certified", jobId: this.card(a.job).jobId, weekEnding: a.end });
        const work = this.work(a.end, [job]).work;
        const check = this.checks.findLast((c) => c.worker === job.worker && c.end === a.end && !c.voided);
        if (!check) { this.blockedActs.push({ step: this.step, cause: "no certified paycheck" }); break; }
        const earned = O.payroll(work, a.end).gross;
        const share = O.cents(O.by(O.q(fixed(check.gross - check.net)), O.divided(O.q(earned), O.q(check.gross))));
        const expected = O.wh347(work, a.end, earned, 0n, share);
        if (row.view !== "certified") throw new Error("Expected certified payroll");
        const [, ...details] = O.parseCsv(csvText(row.csv));
        if (this.card(a.job).alternateClassId)
          this.check("I11", "WH-347 retains both dated classifications", ["Electrician", "Laborer"],
            ["Electrician", "Laborer"].filter((label) => details.some((d) => d.includes(label))), opKey(op.name));
        const columns = (kind: "straight" | "overtime") => Array.from({ length: 7 }, (_, i) =>
          expected.days.find(({ date }) => date === O.nextDay(a.end, i - 6))?.[kind] ?? "0");
        const hours = (type: "ST" | "OT") => Array.from({ length: 7 }, (_, i) =>
          O.qty(O.sum(details.filter((d) => d[7] === type).map((d) => O.q(d[8 + i] || "0")))));
        const money = details.find((d) => d[20]);
        this.check("I11", "WH-347 worked hours, gross, cash fringe, deductions and net",
          [columns("straight"), columns("overtime"), expected.earned, expected.earned, expected.fringe, expected.deductions, expected.net],
          [hours("ST"), hours("OT"), money?.[19], money?.[20], money?.[18] || "0.00", money?.[24], money?.[25]], opKey(op.name));
        break;
      }
      default: return ({ ...gaps, ...guards }[a.kind] as Gap<typeof a.kind>)(this, a as never);
    }
  }
}

const file = must(process.env.SIM_JOB, "job envelope");
const job = JSON.parse(readFileSync(file, "utf8")) as Run;
test(job.id, async () => {
  let sim: Simulation | undefined, error: string | undefined;
  try {
    const source = decode(job.workload);
    sim = new Simulation(await wired(), source);
    await sim.setup();
    for (const action of source.acts) await (action.kind === "swarm" ? swarm(sim, action) : sim.attempt(action));
  } catch (e) {
    error = e instanceof Error ? e.stack ?? e.message : String(e);
  }
  const findings = sim?.findings ?? [];
  const log = process.env.SIM_MUTATION_LOG;
  const mutationApplied = !!(job.plant && log && existsSync(log) && readFileSync(log, "utf8") === job.plant);
  if (job.plant && !mutationApplied) error ??= `${job.plant} did not transform a loaded source module`;
  if (sim?.blockedActs.length && !findings.length) error ??= "Dependent acts were blocked without a classified finding";
  console.log("SIM_RESULT " + JSON.stringify({
    ...job, stamp: O.MOCKS, status: error ? "harness" : findings.length ? "fail" : "pass", error, findings, checked: sim?.checked ?? {},
    ...(job.workload.acts.some((a) => ["swarm", "branch", "heal"].includes(a.kind)) && sim ? { workload: { ...job.workload, acts: sim.trace }, sometimes: Object.fromEntries([...[...MANDATORY, ...WANTED].map((name) => [name, 0]), ...sim.milestones]),
      mandatory: MANDATORY, always: ALWAYS, branchMinima: sim.branchMinima } : {}),
    coverage: sim?.coverage ?? {}, metrics: sim?.metrics() ?? {}, clock: sim?.probes ?? [], mutationApplied,
    ceiling_only: sim?.ceilings ?? [], policies: sim?.policies ?? [], blocked: sim?.blockedActs ?? [],
    resources: { clientStatements: sim?.queryCount ?? 0, rssMaxKiB: process.resourceUsage().maxRSS, rssSampledBytes: sim?.peakSampledRss ?? 0 },
  }));
});
