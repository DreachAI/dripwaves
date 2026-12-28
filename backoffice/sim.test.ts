import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { test } from "vitest";
import { csvText, digest } from "@drip/base/contract";
import { id } from "@drip/base/id";
import { planned, type LinkOp, type Op, type Plan, type Verdict } from "@drip/base/op";
import { SESSION } from "@drip/base/pool";
import { seal } from "@drip/base/secret";
import { blobStorage, STEVE, vault, vaultEnv, watchQueries, wordOf, type World } from "@drip/base/testkit/world";
import * as ats from "@drip/ats/routes";
import * as backoffice from "@drip/backoffice/routes";
import * as fixtures from "../../../backoffice/test/world.ts";
import { catalog } from "../../settings.ts";
import { wired } from "../world.ts";
import * as O from "./oracle.ts";
import { decode, type Act, type Job, type Run, type Workload } from "./workload.ts";

const ao = ats.operations, bo = backoffice.operations;
const clocked = { latitude: 40, longitude: -75, accuracy_m: 5 };
const TAX = "POST /payroll/v2/paychecks-batch";
const MOCK_TAX = 4250n;
const vertexIds = JSON.parse(fixtures.VAULT["vertex-identifiers"]);
const payrollVault = vault({
  ...fixtures.VAULT, "vertex-identifiers": JSON.stringify({
    ...vertexIds, sutaTaxIdByState: { ...vertexIds.sutaTaxIdByState, AK: "403", NV: "403" },
  }),
});
const SETTINGS = {
  receivable_account: "AR", revenue_account: "Revenue", tax_account: "Tax", cash_account: "Cash",
  msp_fee_account: "MSP fees", bad_debt_account: "Bad debt", vendor_cost_account: "Vendor cost", payable_account: "AP",
  wages_account: "Wages", contractor_account: "Contractors", reimbursements_account: "Reimbursements",
  employer_tax_account: "Employer tax", payroll_taxes_account: "Payroll tax", deductions_account: "Deductions", net_pay_account: "Net pay",
};
const snapshots = ["account", "application", "change", "company", "employment", "hours", "invoice",
  "job", "line", "paycheck", "payment", "placement", "run", "site"].map((table) =>
  `select '${table}' as name, count(*)::int as count, md5(string_agg(to_jsonb(t)::text, '' order by id)) as content from ${table} t`,
).join(" union all ") + " order by name";
const live = Object.entries({ ats, backoffice }).flatMap(([module, bundle]) =>
  O.routeGroups.flatMap((group) => Object.keys(bundle[group as keyof typeof bundle] ?? {}).map((name) => O.capability(module, group, name))),
);
const opsModule = (name: string) => name.startsWith("ats.") && !["ats.fees", "ats.wc_hours"].includes(name) ? "ats" : "backoffice";
const opKey = (name: string, group = "operations") => O.capability(opsModule(name), group, name);
const priorities: O.Coverage[] = ["NOT_RUN", "NOT_IMPLEMENTED", "MOCKED (not proven)", "EXERCISED_ONLY", "EXPECTED_REFUSAL", "PROVEN", "FAIL"];
type Link = { id: string; hash: string };
const must = <T>(x: T | undefined | null, note: string): NonNullable<T> => {
  if (x === undefined || x === null) throw new Error(`Missing ${note}`);
  return x;
};
const dateIn = (date: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", {
  timeZone, year: "numeric", month: "2-digit", day: "2-digit",
}).format(date);
const fixed = (n: bigint) => O.decimal(n);
const sorted = (strings: readonly string[]) => [...strings].sort();
function totals<K>(map: Map<K, bigint>, key: K, amount: bigint) { map.set(key, (map.get(key) ?? 0n) + amount); }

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

interface Card {
  id: string; jobId: string; link: Link; companyId: string;
  site: fixtures.Site & { latitude: number; longitude: number; radius_m: number };
  sites: { from: string; state: Job["state"] }[];
  terms: { from: string; pay: string; bill: string; shiftPay?: string; shiftBill?: string }[];
  currentPremium: { shift_pay: string | null; shift_charge: string | null };
}
interface Sheet {
  job: string; end: string; revision: string; days: string[]; shifts: boolean; bonus: string; approved: boolean;
}
interface Check {
  id: string; worker: string; end: string; payDate: string; gross: bigint; hours: O.Q;
  net: bigint; withheld: bigint; recovery: bigint; held: boolean; taxed?: boolean; locked?: boolean; voided?: boolean;
}
interface Bill {
  id: string; client: string; end: string; subtotal: bigint; tax: bigint; amounts: O.ArMovement[];
}
type Meter = { ms: number; sql: number };

class Simulation {
  readonly w: World;
  readonly workload: Workload;
  readonly coverage = O.coverageLedger(live);
  readonly checked: Partial<Record<O.Invariant, number>> = { I13: 1 };
  readonly findings: O.Finding[] = [];
  readonly measures = new Map<string, Meter[]>();
  readonly clients = new Map<string, string>();
  readonly people = new Map<string, string>();
  readonly cards = new Map<string, Card>();
  readonly sheets = new Map<string, Sheet>();
  readonly newest = new Map<string, string>();
  readonly checks: Check[] = [];
  readonly recoveries = new Map<string, { sourceEnd: string; sourcePayDate: string; limit: bigint; balance: bigint }>();
  readonly bills = new Map<string, Bill>();
  readonly invoiced = new Map<string, O.Billing>();
  readonly receipts = new Map<string, { id: string; client: string; parts: O.ArMovement[]; invoices: string[] }>();
  readonly movements = new Map<string, O.ArMovement[]>();
  readonly postings: { day: string; account: string; delta: bigint }[] = [];
  readonly probes: Awaited<ReturnType<typeof clocks>>[] = [];
  readonly queried: string[];
  readonly files: ReturnType<typeof blobStorage>;
  readonly vertex: ReturnType<typeof fixtures.mockVertex>;
  turn = "";
  step = -1;

  constructor(w: World, workload: Workload) {
    this.w = w;
    this.workload = workload;
    this.queried = watchQueries(w, "");
    this.files = blobStorage(w);
    this.vertex = fixtures.mockVertex({
      ...payrollVault, ...this.files.routes,
      ...(workload.acts.some((a) => a.kind === "tax" && a.retry) ? {
        [TAX]: [new Response(null, { status: 429, headers: { "retry-after": "1800" } }),
          (req: Request) => fixtures.calculate(req)],
      } : {}),
    });
  }

  mark(key: string, status: O.Coverage) {
    const before = this.coverage[key];
    if (!before) throw new Error(`I13: undeclared coverage ${key}`);
    if (priorities.indexOf(status) > priorities.indexOf(before)) this.coverage[key] = status;
  }
  check(invariant: O.Invariant, check: string, expected: unknown, actual: unknown, ...proved: string[]) {
    this.checked[invariant] = (this.checked[invariant] ?? 0) + 1;
    const ok = isDeepStrictEqual(expected, actual);
    if (!ok) this.findings.push({ invariant, check, expected: expected ?? null, actual: actual ?? null, step: this.step });
    for (const key of proved) this.mark(key, ok ? "PROVEN" : "FAIL");
    return ok;
  }
  async timed<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.queried.length, start = performance.now();
    try { return await work(); }
    finally {
      const samples = this.measures.get(key) ?? [];
      samples.push({ ms: performance.now() - start, sql: this.queried.length - before });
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
    const press = () => link ? this.w.link(op as LinkOp<I, F, P>, input, link) : this.w.act(op, input, STEVE);
    const send = () => this.timed(op.name, press);
    const before = mode === "stale" ? await this.w.admin.unsafe(snapshots) : null;
    const [first, second] = mode === "double"
      ? await this.timed(`${op.name}#double`, () => Promise.all([press(), press()]))
      : [await send(), undefined];
    const word = wordOf(first);
    if (mode === "double") {
      if (!this.check("I10", `${op.name}: double response`, [want, want], [word, wordOf(must(second, "second press"))]))
        this.mark(key, "FAIL");
      const changeId = (input as { changeId?: string }).changeId;
      if (changeId && planned(first) && !this.check("I10", `${op.name}: double commits one change`, 1,
        await this.w.count`change where id = ${changeId}::uuid`)) this.mark(key, "FAIL");
    }
    if (mode === "replay" || mode === "double") {
      const state = await this.w.admin.unsafe(snapshots);
      const again = wordOf(await send());
      const after = await this.w.admin.unsafe(snapshots);
      if (!this.check("I10", `${op.name}: same changeId has no second effect`, { word, unchanged: true },
        { word: again, unchanged: isDeepStrictEqual(state, after) })) this.mark(key, "FAIL");
    }
    if (mode === "stale") {
      const refused = this.check("I10", `${op.name}: stale token has no effect`, { word: want, unchanged: true },
        { word, unchanged: isDeepStrictEqual(before, await this.w.admin.unsafe(snapshots)) });
      this.mark(key, refused ? "EXPECTED_REFUSAL" : "FAIL");
      return first;
    }
    if (want && want !== word || !want && !planned(first))
      throw new Error(`Act ${this.step + 1} ${this.turn} ${op.name}: expected ${want ?? "plan"}, got ${JSON.stringify(first)}`);
    this.mark(key, planned(first) ? "EXERCISED_ONLY" : "EXPECTED_REFUSAL");
    return first;
  }
  async plan<I, F, P extends Plan>(op: Op<I, F, P>, input: unknown, want?: string, mode?: Act["mode"], link?: Link): Promise<P> {
    const result = await this.call(op, input, want, mode, link);
    if (!planned(result)) throw new Error(`${op.name}: ${JSON.stringify(result)}`);
    return result;
  }
  press() { return id(this.w.clock.now()); }
  today() { return dateIn(this.w.clock.now(), this.workload.zone); }
  async jump(at: string) {
    const ms = Date.parse(at);
    if (ms === this.w.clock.now().getTime()) return;
    await setClock(this.w, ms);
    await clocks(this.w, true);
  }
  site(state: Job["state"]) {
    return { ...fixtures.SITES[state.toLowerCase() as keyof typeof fixtures.SITES], latitude: clocked.latitude, longitude: clocked.longitude, radius_m: 100 };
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
    const firms = workload.employers.map((e) => ({
      ...e, fein: e.fein ?? (workload.employers.length === 1 ? null : `12-34567${String(workload.employers.indexOf(e)).padStart(2, "0")}`),
    }));
    const register = workload.acts.some((a) => a.kind === "register");
    if (register && firms.length === 1 && !firms[0]!.fein) firms[0]!.fein = "12-3456789";
    const states = ["PA", "CA", "CO", "AK", "NV", "OH", "TX", "KY"];
    const rates = Object.fromEntries(states.map((s) => [s, "3.1"]));
    const years = new Set([this.today().slice(0, 4), ...workload.acts.flatMap((a) => [
      ...(a.at ? [a.at.slice(0, 4)] : []), ...("end" in a ? [a.end.slice(0, 4)] : []),
      ...("payDate" in a && a.payDate ? [a.payDate.slice(0, 4)] : []),
    ])]);
    const suta = { accounts: Object.fromEntries(states.map((s) => [s, "17-1234567"])),
      ...Object.fromEntries([...years].map((y) => [y, rates])) };
    w.env({ ...vaultEnv(), VERTEX_PAYROLL_URL: "https://payroll-test.vertexcloud.com/payroll", PUBLIC_URL: "https://app.example" });
    await w.seed.workspacePatch({
      country: "US", time_zone: workload.zone, features: { backoffice: true },
      ats: { week_ending: "sunday", timeclock: { daily_overtime_hours: null, weekly_overtime_hours: 40, breaks: "unpaid", maximum_shift_hours: 24 } },
      backoffice: {
        ...fixtures.reporting(firms.length === 1 ? firms[0]!.fein : null), ...SETTINGS, first_invoice_number: 1, payment_terms_days: 30,
        ...(workload.biweeklyAnchor ? { payroll_schedule: { frequency: "biweekly", anchor: workload.biweeklyAnchor } } : {}),
        ...(firms.length > 1 ? { employers: firms.map(({ fein, name }) => ({ fein, name, ...fixtures.CONTACT,
          ohio_employer_id: null, kentucky_account_number: null,
        })) } : {}),
        suta_rates: Object.fromEntries([w.workspaceId, ...firms.map((e) => e.fein ?? w.workspaceId)].map((k) => [k, suta])),
      },
      ...(workload.workers.some((e) => e.bank) ? fixtures.ACH : {}),
    });
    const from = O.nextDay(this.today(), -60), until = O.nextDay(this.today(), 450);
    const employerIds = new Map<string, string>();
    for (const e of firms) employerIds.set(e.id, await fixtures.seedEmployer(w, e.fein, e.fein ? e.name : null));
    for (const c of workload.clients) {
      const data = {
        ...(c.tax ? { sales_tax_rate: c.tax } : {}),
        ...(c.paServiceFee ? { sales_tax_basis: "pa_service_fee", invoice_with_hours: true } : {}),
        ...(c.vendorTerms === undefined ? {} : { vendor: true, payment_terms_days: c.vendorTerms, pay_when_paid: true }),
      };
      this.clients.set(c.id, await w.seed.company({ name: c.id, kind: "prospect", data }));
    }
    for (const [i, p] of workload.workers.entries()) {
      const person = await w.seed.person({ name: p.id });
      this.people.set(p.id, person);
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
        payroll: { ...fixtures.PAYROLL, deductions, ...(p.contractor ? { is_1099: true, w4: null } : {}) },
        tax_id: { sealed: seal(tax), last_four: tax.slice(-4) },
        ...(primary ? { bank_account: primary, ...(secondary ? { bank_split: secondary } : {}) } : {}),
      }, { hiredOn: from, employerId: must(employerIds.get(p.employer), "legal employer") });
      if (primary) {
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
    for (const j of workload.jobs) {
      const personId = must(this.people.get(j.worker), j.worker), companyId = must(this.clients.get(j.client), j.client);
      const site = this.site(j.state), applicationId = this.press();
      const premium = { shift_pay: j.shiftPay ?? null, shift_charge: j.shiftBill ?? null };
      const firm = firms.find(({ id }) => id === this.person(j.worker).employer);
      const jobId = await w.seed.job({ companyId, title: j.id, data: { type: "contract", site, ...premium,
        ...(firm?.fein ? { employer_fein: firm.fein } : {}),
        ...(j.certified ? { prevailing_wage: { project_name: "Bridge", project_number: "007",
          classification: "Electrician", cash_fringe_usd: "0" } } : {}),
      } });
      const link = { id: applicationId, hash: digest(`${workload.seed}/${j.id}`) };
      await w.seed.card({ id: applicationId, jobId, personId, status: "sourced",
        data: { timeclock: { hash: link.hash, person_id: personId, job_id: jobId } } });
      const placement = {
        type: "contract", placed_on: from, start_on: from, ends_on: until, guarantee_days: 90,
        pay: j.pay, charge: j.bill, unit: j.unit ?? "hour", currency: "USD",
        ...(j.unit === "week" ? { exempt: false } : {}),
        ...(!j.unit || j.unit === "hour" ? {
          overtime_charge: O.money(O.by(O.q(j.bill), O.q("1.5"))), double_time_charge: O.money(O.by(O.q(j.bill), O.q(2))),
        } : { overtime_charge: null, double_time_charge: null }),
        fee: null, fee_percent: null, fell_off: null, splits: [{ name: "Fixture", share: 100 }], installments: [],
        ...(j.vendor ? { pay_to_id: must(this.clients.get(j.vendor), j.vendor) } : {}),
      };
      await this.plan(ao["ats.move"], { jobId, to: "placed", moves: [{ applicationId, seen: "sourced" }],
        rejection: null, changeId: this.press(), placement }, "moved");
      this.cards.set(j.id, {
        id: applicationId, link, jobId, companyId, site, sites: [{ from, state: j.state }],
        terms: [{ from, pay: j.pay, bill: j.bill, shiftPay: j.shiftPay, shiftBill: j.shiftBill }], currentPremium: premium,
      });
    }
  }

  card(job: string) { return must(this.cards.get(job), job); }
  job(job: string) { return must(this.workload.jobs.find((j) => j.id === job), job); }
  person(worker: string) { return must(this.workload.workers.find((p) => p.id === worker), worker); }
  move(client: string, part: O.ArMovement) {
    const list = this.movements.get(client) ?? [];
    list.push(part); this.movements.set(client, list);
  }
  post(day: string, debit: string, credit: string, delta: bigint) {
    this.postings.push({ day, account: debit, delta }, { day, account: credit, delta: -delta });
  }
  work(week: string, jobs: readonly Job[]) {
    const sheets = jobs.flatMap((j) => {
      const row = this.sheets.get(`${j.id}/${week}`);
      return row?.approved ? [row] : [];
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
    return { work, bonus: fixed(sheets.reduce((sum, s) => sum + O.cents(s.bonus), 0n)) };
  }

  async record(a: Extract<Act, { kind: "record" }>) {
    const key = `${a.job}/${a.end}`, prev = this.sheets.get(key), changeId = this.press();
    const hours = {
      previousId: a.mode === "stale" ? null : this.newest.get(a.job) ?? null, weekEnding: a.end, days: a.days,
      ...(a.shifts ? { shiftDays: a.days.map((h) => O.q(h)[0] > 0n) } : {}),
      ...(a.bonus ? { adjustments: [{ kind: "bonus", amount: a.bonus }] } : {}),
    };
    const result = await this.call(ao["ats.record_hours"], { applicationId: this.card(a.job).id, changeId, hours },
      a.expect ?? (a.mode === "stale" ? "conflict" : "recorded"), a.mode);
    if (a.mode === "stale" || !planned(result)) return;
    this.newest.set(a.job, changeId);
    this.sheets.set(key, { job: a.job, end: a.end, revision: changeId, days: a.days, shifts: a.shifts ?? false,
      bonus: a.bonus ?? prev?.bonus ?? "0", approved: false });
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
      const meals = this.job(a.job).state === "CA" && a.hours > 5 ? Math.ceil(a.hours / 10) : 0;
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
      const elapsed = 8 * 60 + a.hours * 60 + 30;
      const endTime = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
      await send({ kind: "typed", dates: [a.day], startTime: "08:00", endTime, breakMinutes: 30, changeId: last }, "recorded");
    }
    days[index] = O.qty(O.plus(O.q(days[index] ?? "0"), O.q(a.hours)));
    this.newest.set(a.job, last);
    this.sheets.set(key, { job: a.job, end: a.end, revision: last, days, shifts: false, bonus: "0", approved: false });
  }
  async approve(a: Extract<Act, { kind: "approve" }>) {
    const sheets = a.jobs.map((j) => must(this.sheets.get(`${j}/${a.end}`), `hours ${j}/${a.end}`));
    const approvals = sheets.map((s) => ({ applicationId: this.card(s.job).id, revisionId: s.revision }));
    if (a.portal) {
      const contact = await this.w.seed.person({ companyId: this.clients.get(a.portal), kind: "contact", name: "Approver" });
      const { url } = await this.plan(ao["ats.share_portal"], { id: this.press(), contactId: contact });
      const hash = digest(must(url, "portal URL").split(".").at(-1) ?? "");
      await this.plan(ats.links["ats.portal_approve"], {
        question: null, approvals: approvals.map((v, i) => ({ ...v, jobId: this.card(sheets[i]!.job).jobId, weekEnding: a.end })),
      }, "approved", a.mode, { id: contact, hash });
    } else {
      // Max press size is 100; large workloads use multiple bounded commits.
      for (let i = 0; i < approvals.length; i += 50) {
        await this.plan(ao["ats.approve_hours"], { weekEnding: a.end, changeId: this.press(),
          approvals: approvals.slice(i, i + 50) }, "recorded", a.mode);
      }
    }
    for (const s of sheets) s.approved = true;
    const saved = await this.w.admin<{ id: string; qty: string }[]>`
      select id::text, quantity::text as qty from hours
      where pay_status = 'approved' and id = any(${sheets.map((s) => s.revision)}::uuid[])`;
    const grouped = Object.fromEntries(sheets.map((s) => [s.job, O.qty(O.sum(s.days.map(O.q)))]));
    const got = Object.fromEntries(sheets.flatMap((s) => saved.filter(({ id }) => id === s.revision).map((r) => [s.job, O.qty(O.q(r.qty))])));
    this.check("I6", "approved hours by assignment", grouped, got,
      a.portal ? opKey("ats.portal_approve", "links") : opKey("ats.approve_hours"));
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

  async bill(a: Extract<Act, { kind: "bill" }>) {
    const client = must(this.workload.clients.find((r) => r.id === a.client), a.client);
    const companyId = must(this.clients.get(a.client), a.client), target = { companyId, weekEnding: a.end };
    const book: O.Billing = { subtotal: 0n, tax: 0n, total: 0n, hours: O.q(0), byState: {} };
    for (const p of this.workload.workers) {
      const work = this.work(a.end, this.workload.jobs.filter((j) => j.client === a.client && j.worker === p.id)).work;
      const price = O.billing(work, a.end, client.tax, client.paServiceFee ? "pa_service_fee" : "gross");
      book.subtotal += price.subtotal; book.tax += price.tax; book.total += price.total; book.hours = O.plus(book.hours, price.hours);
      for (const [site, cents] of Object.entries(price.byState)) book.byState[site] = (book.byState[site] ?? 0n) + cents;
    }
    const k = `${a.client}/${a.end}`, earlier = this.invoiced.get(k);
    const { seen } = await this.plan(bo["backoffice.invoice"], target);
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
    const bill = book.subtotal - prior.subtotal, tax = book.tax - prior.tax;
    this.check("I2", "issued client subtotal", fixed(bill), fixed(O.cents(row.total) - O.cents(row.tax)), opKey(bo["backoffice.issue_invoice"].name));
    this.check("I3", "sales tax and credit/reissue total", [fixed(tax), fixed(bill + tax)], [fixed(O.cents(row.tax)), fixed(O.cents(row.total))]);
    const [paidHours] = await this.w.admin<{ qty: string }[]>`
      select coalesce(sum(case when kind = 'reversal' then -abs((data->>'quantity')::numeric)
        else (data->>'quantity')::numeric end), 0)::text as qty from line where invoice_id = any(${ids}::uuid[])
        and code in ('regular','overtime','double_time','itemized_overtime','day') and not (data ? 'credit_of')`;
    // A partial concession reverses only remaining dollars, not a fractional ownership of hours.
    this.check("I6", "net billed hours or day units", O.qty(O.minus(book.hours, prior.hours)), O.qty(O.q(paidHours?.qty ?? "0")));
    if (this.workload.acts.some((act) => act.kind === "move-site") && !earlier) {
      const states = await this.w.admin<{ state: string; amount: string }[]>`
        select data->>'state' as state, sum(amount)::text as amount from line
        where invoice_id = any(${ids}::uuid[]) and code in ('regular', 'overtime', 'double_time') group by 1`;
      this.check("I2", "invoice work-state attribution", Object.fromEntries(Object.entries(book.byState).map(([s, v]) => [s, fixed(v)])),
        Object.fromEntries(states.map(({ state, amount }) => [state, fixed(O.cents(amount))])), opKey(ao["ats.edit_job"].name));
    }
    const part: O.ArMovement = { kind: "invoice", amount: bill + tax, day: this.today() };
    this.invoiced.set(k, book);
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
  async money(a: Extract<Act, { kind: "credit" | "receipt" | "undo-receipt" | "writeoff" | "refund" }>) {
    const issue = bo["backoffice.issue_invoice"];
    const changeId = this.press(), paidOn = this.today();
    const press = (input: object) => this.plan(issue, { changeId, ...input }, "issued", a.mode);
    const add = (bill: Bill | undefined, client: string, kind: O.ArMovement["kind"], amount: bigint, account: string) => {
      const part = { kind, amount, day: paidOn } as const;
      this.move(client, part); bill?.amounts.push(part); this.post(paidOn, account, "AR", amount);
      return part;
    };
    if (a.kind === "receipt") {
      const selected = a.allocations ?? (a.invoice ? [{ invoice: a.invoice, amount: a.amount, msp: a.msp }] : []);
      const input = selected.length === 1 && !selected[0]?.msp
        ? { invoiceId: this.bills.get(selected[0]!.invoice)?.id } : {
          companyId: this.clients.get(a.client), ...(selected.length ? { allocations: selected.map((x) => ({
            invoiceId: this.bills.get(x.invoice)?.id, amountUsd: x.amount, ...(x.msp ? { mspFeeUsd: x.msp } : {}),
          })) } : { invoiceIds: [], confirmCredit: true }),
        };
      const result = await press({ ...input, amountUsd: a.amount, paidOn });
      const id = must(result.invoiceId, "receipt payment id");
      const parts: O.ArMovement[] = selected.flatMap(({ invoice, amount, msp }) => {
        const bill = must(this.bills.get(invoice), invoice);
        return [add(bill, a.client, "cash", O.cents(amount), "Cash"),
          ...(msp ? [add(bill, a.client, "msp", O.cents(msp), "MSP fees")] : [])];
      });
      const unapplied = O.cents(a.amount) - parts.filter(({ kind }) => kind === "cash").reduce((n, p) => n + p.amount, 0n);
      if (unapplied) parts.push(add(undefined, a.client, "deposit", unapplied, "Cash"));
      this.receipts.set(a.as, { id, client: a.client, parts, invoices: selected.map(({ invoice }) => invoice) });
      const [saved] = await this.w.admin<{ amount: string }[]>`select amount::text from payment where id = ${id}::uuid`;
      this.check("I4", "saved cash receipt", fixed(O.cents(a.amount)), fixed(O.cents(must(saved, "receipt row").amount)), opKey(issue.name));
      await this.ar(a.client, this.bills.get(selected[0]?.invoice ?? "")?.end ?? this.today());
    } else if (a.kind === "undo-receipt") {
      const receipt = must(this.receipts.get(a.receipt), a.receipt);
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
      await this.ar(receipt.client, this.bills.get(receipt.invoices[0] ?? "")?.end ?? this.today());
    } else if (a.kind === "refund") {
      const amount = O.cents(a.amount);
      const result = await press({ companyId: this.clients.get(a.client), paidOn, amountUsd: a.amount, refund: true });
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
        add(bill, bill.client, "writeoff", amount, "Bad debt");
      } else {
        const result = await press({ companyId: this.clients.get(bill.client), creditInvoiceId: bill.id,
          reason: "Fixture concession", amountUsd: a.amount });
        const tax = O.creditTax(amount, bill.subtotal, bill.tax);
        const [saved] = await this.w.admin<{ total: string }[]>`select total::text from invoice where id = ${result.invoiceId}::uuid`;
        this.check("I3", "partial credit memo total", fixed(-amount - tax), fixed(O.cents(must(saved, "credit memo row").total)), opKey(issue.name));
        const part = { kind: "credit", amount: amount + tax, day: paidOn } as const;
        this.move(bill.client, part); bill.amounts.push(part);
        this.post(paidOn, "Revenue", "AR", amount); this.post(paidOn, "Tax", "AR", tax);
        this.bills.set(a.as, { ...bill, id: must(result.invoiceId, "credit memo ID"), subtotal: -amount, tax: -tax, amounts: [part] });
        const key = `${bill.client}/${bill.end}`, before = must(this.invoiced.get(key), "original bill model");
        this.invoiced.set(key, { ...before, subtotal: before.subtotal - amount, tax: before.tax - tax, total: before.total - amount - tax });
      }
      await this.ar(bill.client, bill.end);
    }
  }

  async export(a: Extract<Act, { kind: "export" }>) {
    const op = bo["backoffice.export_accounting"], key = opKey(op.name);
    const result = await this.plan(op, { fromDay: a.from, throughDay: a.through });
    let gl: ReturnType<typeof O.journal>;
    try { gl = O.journal(result.quickbooks.map((file) => csvText(file))); }
    catch (error) { this.check("I8", "accounting CSV structure", "valid balanced journal CSV", String(error), key); return; }
    for (const [number, value] of gl.journals) this.check("I8", `journal ${number.slice(0, 3)} imbalance`,
      fixed(value.debit), fixed(value.credit), key);
    this.check("I8", "trial balance", "0.00", fixed(gl.trial), key);
    const expected = new Map<string, bigint>();
    for (const p of this.postings) if (a.from <= p.day && p.day <= a.through) totals(expected, p.account, p.delta);
    const accounts = ["AR", "Revenue", "Tax", "Cash", "MSP fees", "Bad debt", "Vendor cost", "AP"];
    this.check("I8", "GL A/R tie-out", fixed(expected.get("AR") ?? 0n), fixed(gl.accounts.get("AR") ?? 0n), key);
    for (const name of accounts.slice(1)) this.check("I8", `GL account ${name}`,
      fixed(expected.get(name) ?? 0n), fixed(gl.accounts.get(name) ?? 0n), key);
    this.check("I8", "GL complete posting totals", result.leftOut.length ? "no omitted journal types" : true,
      result.leftOut.length ? result.leftOut : true, key);
  }

  payTarget(client: string, end: string) { return { companyId: must(this.clients.get(client), client), weekEnding: end }; }
  async payroll(a: Extract<Act, { kind: "pay" }>) {
    const target = this.payTarget(a.client, a.end);
    const op = bo["backoffice.pay_run"], issue = bo["backoffice.issue_paychecks"];
    const ask = { ...target, ...(a.payDate ? { payDate: a.payDate } : {}) };
    const run = await this.plan(op, ask);
    const biweekly = this.workload.biweeklyAnchor !== undefined;
    const weeks = biweekly ? [O.nextDay(a.end, -7), a.end] : [a.end];
    const periodStart = O.nextDay(weeks[0]!, -6), periodEnd = O.nextDay(a.end, 1);
    const payDate = a.payDate ?? run.issue?.payDate ?? this.today();
    this.check("I12", "fixed workweek/pay-period span", [biweekly ? "biweekly" : "weekly", periodStart, a.end],
      [run.frequency, run.weekStart, run.weekEnding], opKey(op.name));
    const due = this.workload.workers.flatMap((worker) => {
      const jobs = this.workload.jobs.filter((j) => j.worker === worker.id && !j.vendor);
      if (!jobs.some((j) => j.client === a.client)) return [];
      const pieces = weeks.map((end) => {
        const { work, bonus } = this.work(end, jobs);
        const salary = jobs.find((j) => j.unit === "week");
        return O.payroll(work, end, { bonus, contractor: worker.contractor,
          ...(salary ? { fixedWeekPay: { amount: salary.pay, covers: "40" } } : {}),
        });
      });
      const paid = this.checks.filter((p) => p.worker === worker.id && p.end === a.end && !p.voided);
      const gross = pieces.reduce((sum, p) => sum + p.gross, 0n) - paid.reduce((sum, p) => sum + p.gross + p.recovery, 0n);
      const hours = O.minus(O.sum(pieces.map((p) => p.hours)), O.sum(paid.map((p) => p.hours)));
      const plain = !biweekly && !paid.length && jobs.length === 1 && (!jobs[0]!.unit || jobs[0]!.unit === "hour");
      const decision = this.recoveries.get(worker.id);
      const recovery = decision && decision.sourceEnd < a.end && O.quarterOf(decision.sourcePayDate) === O.quarterOf(payDate) &&
        O.quarterOf(payDate) === O.quarterOf(this.today())
        ? O.recoverable(gross, hours, decision.limit, decision.balance) : 0n;
      return gross > 0n ? [{ worker, gross, hours, classified: plain ? pieces[0] : undefined, decision, recovery }] : [];
    });
    this.check("I1", "worker count in pay quote", due.length, run.checks.length, opKey(op.name));
    for (const { worker, gross, classified, decision, recovery } of due) {
      const line = run.checks.find((p) => p.personId === this.people.get(worker.id));
      this.check("I1", `gross quote: ${worker.id}`, fixed(gross - recovery), line ? fixed(O.cents(line.grossUsd)) : null, opKey(op.name));
      if (line && decision) this.check("I5", `authorized payroll recovery: ${worker.id}`, fixed(recovery),
        fixed((line.overpaymentProposals ?? []).reduce((n, line) => n - O.cents(line.amount), 0n)), opKey(op.name));
      if (classified && line) this.check("I1", `regular/OT hours: ${worker.id}`,
        [O.qty(classified.regular), O.qty(O.plus(classified.overtime, classified.double))],
        [O.qty(O.q(line.hours.regular)), O.qty(O.q(line.hours.overtime))], opKey(op.name));
    }
    if (run.checks.length === 0 || !run.issue) {
      this.check("I5", "pay act has checks and an issue offer", { checks: true, offer: true },
        { checks: run.checks.length > 0, offer: Boolean(run.issue) }, opKey(op.name));
      return;
    }
    const input = { ...run.issue, changeId: this.press(),
      ...(a.payDate ? { confirmed: true } : {}), ...(a.mode === "stale" ? { seen: "0".repeat(64) } : {}) };
    if (a.mode === "stale" || a.expect && a.expect !== "issued") {
      await this.call(issue, input, a.expect ?? "conflict", a.mode);
      return;
    }
    const previouslyIssued = this.checks.map((p) => p.id);
    const priorRows = () => this.w.admin`select id::text, to_jsonb(paycheck) as body from paycheck
      where id = any(${previouslyIssued}::uuid[]) order by id`;
    const before = await priorRows();
    const result = await this.plan(issue, input, "issued", a.mode);
    this.check("I6", "prior paycheck stays unchanged during supplemental issue", true, isDeepStrictEqual(before, await priorRows()));
    const saved = await this.w.admin<{ id: string; person: string; gross: string; start: string; end: string; pay_date: string; lines: string; hours: string; contractor: boolean }[]>`
      select p.id::text, p.person_id::text as person, p.gross::text, p.pay_date::text, p.period_start::text as start, p.period_end::text as end,
        coalesce(sum(l.amount) filter (where l.kind not in ('tax','deduction','oncost')), 0)::text as lines,
        coalesce(sum((l.data->>'quantity')::numeric) filter (where l.code in ('regular','overtime','double_time','itemized_overtime','day','salary')), 0)::text as hours,
        coalesce(bool_and(l.code = 'regular' and coalesce(l.data->>'multiple','1') in ('1','1.0','1.00'))
          filter (where l.code in ('regular','overtime','double_time','itemized_overtime')), false) as contractor
      from paycheck p left join line l on l.paycheck_id = p.id where p.id = any(${result.paycheckIds}::uuid[]) group by p.id`;
    const payId = opKey(issue.name);
    this.check("I1", "saved check count", due.length, saved.length, payId);
    for (const p of due) {
      const row = saved.find((r) => r.person === this.people.get(p.worker.id));
      this.check("I1", `saved gross: ${p.worker.id}`, fixed(p.gross), row ? fixed(O.cents(row.gross)) : null, payId);
      if (!row) continue;
      const { decision, recovery } = p;
      if (decision) decision.balance -= recovery;
      this.check("I6", `paid hours: ${p.worker.id}`, O.qty(p.hours), O.qty(O.q(row.hours)), payId);
      this.check("I1", `check line sum: ${p.worker.id}`, fixed(O.cents(row.gross)), fixed(O.cents(row.lines)), payId);
      if (p.worker.contractor) this.check("I1", "1099 straight-time lines", true, row.contractor, payId);
      this.check("I12", "saved pay date and period", [payDate, periodStart, periodEnd], [row.pay_date, row.start, row.end]);
      const prior = this.checks.filter((c) => c.worker === p.worker.id && !c.voided);
      const taken = (rows: Check[]) => rows.reduce((n, c) => n + c.withheld, 0n);
      const d = p.worker.deduction;
      const net = O.netPay(p.gross, p.worker.contractor ? 0n : MOCK_TAX, d ? [{
        installment: O.cents(d.installment), cap: d.cap ? O.cents(d.cap) : undefined, taken: taken(prior),
        annualCap: d.annual ? O.cents(d.annual) : undefined, takenThisYear: taken(prior.filter((c) => c.payDate.slice(0, 4) === payDate.slice(0, 4))),
      }] : [], recovery);
      this.checks.push({ id: row.id, worker: p.worker.id, end: a.end, payDate, gross: p.gross - recovery, hours: p.hours,
        net: net.net, withheld: net.holds[0] ?? 0n, recovery, held: net.held });
    }
  }
  async tax(a: Extract<Act, { kind: "tax" }>) {
    const due = () => this.w.count`run where kind = 'pay_tax' and status in ('requested', 'running') and due_at <= clock_timestamp()`;
    for (let tries = 0; ; tries++) {
      if (tries > this.checks.length + 4) throw new Error("Mock tax jobs did not drain");
      await this.timed("run.pay_tax", () => this.w.tick(0));
      if (a.retry || a.calls !== undefined || await due() === 0) break;
    }
    const calls = this.vertex(TAX);
    if (a.calls !== undefined) this.check("I5", "Vertex retry calls (mock)", a.calls, calls);
    if (a.retry) {
      const [job] = await this.w.admin<{ due_at: Date }[]>`select due_at from run where kind = 'pay_tax'`;
      this.check("I5", "Vertex retry delay (mock)", 1800, job ? (job.due_at.getTime() - this.w.clock.now().getTime()) / 1000 : null);
    }
    const saved = await this.w.admin<{ id: string; net: string | null; gross: string; taxed: boolean; deductions: string; recovery: string }[]>`
      select id::text, net::text, gross::text, coalesce(jsonb_typeof(data->'taxes') = 'array', false) as taxed,
        coalesce((select sum((d->>'amount_usd')::numeric) from jsonb_array_elements(coalesce(data->'deductions','[]')) d), 0)::text as deductions,
        coalesce((select sum(l.amount) from line l where l.paycheck_id = paycheck.id and l.code = 'overpayment_recovery'), 0)::text as recovery
      from paycheck where status <> 'reversal'`;
    for (const x of this.checks.filter((c) => !c.voided)) {
      const row = must(saved.find((s) => s.id === x.id), "paycheck in tax settle");
      const contractor = this.person(x.worker).contractor;
      if (a.retry || (a.calls ?? 2) === 1) {
        this.check("I5", "check pending before mock retry", false, row.taxed);
        continue;
      }
      if (!x.taxed) {
        if (x.held) {
          const [hold] = await this.w.admin<{ text: string }[]>`select data::text as text from run
            where kind = 'pay_tax' and data::text like ${`%${x.id}%`} order by id desc limit 1`;
          this.check("I5", `negative-net check held: ${x.worker}`, [false, true],
            [row.taxed, /exceeds wages|too little pay/i.test(hold?.text ?? "")], opKey("run.pay_tax", "routes"));
          continue;
        }
        x.taxed = row.taxed;
        this.check("I5", `mock tax settlement saved: ${x.worker}`, true, row.taxed);
        const expectedNet = O.cents(row.gross) - (contractor ? 0n : MOCK_TAX) - x.withheld;
        this.check("I5", `net after mock tax and capped deductions: ${x.worker}`, [fixed(expectedNet), fixed(x.withheld)],
          [row.net === null ? null : fixed(O.cents(row.net)), fixed(O.cents(row.deductions))],
          ...(calls ? [opKey("run.pay_tax", "routes")] : []));
        if (x.recovery) this.check("I5", `recovery in settled earnings and net: ${x.worker}`,
          [fixed(-x.recovery), fixed(x.gross), fixed(x.net)], [fixed(O.cents(row.recovery)), fixed(O.cents(row.gross)), row.net],
          opKey(bo["backoffice.resolve_overpayment"].name));
      }
      if (contractor && this.workload.workers.every((p) => p.contractor))
        this.check("I5", "1099 does not call W-2 tax", 0, calls);
    }
  }
  async lock(a: Extract<Act, { kind: "lock" }>) {
    const target = this.payTarget(a.client, a.end);
    const run = await this.plan(bo["backoffice.pay_run"], target);
    const offer = run.lockOffers[0];
    if (!offer) throw new Error(`No lock offer: ${JSON.stringify(run.taxFindings)}`);
    const result = await this.plan(bo["backoffice.lock_paychecks"], {
      ...target, changeId: this.press(), paycheckIds: offer.paycheckIds, seen: offer.seen, ...(!a.ach && { paper: true }),
    }, "locked", a.mode);
    for (const c of this.checks) if (result.lockedIds.includes(c.id)) c.locked = true;
    if (this.workload.acts.some((act) => act.kind === "register")) {
      const locked = await this.plan(bo["backoffice.pay_run"], target);
      for (const c of this.checks.filter((c) => result.lockedIds.includes(c.id))) {
        const ytd = O.payDateTotals(this.checks.filter((x) => x.worker === c.worker && x.locked), c.payDate, "ytd");
        this.check("I12", `stub YTD gross: ${c.worker}`, fixed(ytd.gross),
          locked.paid.find((p) => p.id === c.id)?.stub?.ytdGrossUsd ?? null, opKey(bo["backoffice.pay_run"].name));
      }
    }
  }
  async ach(a: Extract<Act, { kind: "ach" }>) {
    await this.timed("run.ach_prepare", () => this.w.tick(0));
    const run = await this.plan(bo["backoffice.pay_run"], this.payTarget(a.client, a.end));
    const file = run.register.achFiles[0];
    const route = O.capability("backoffice", "routes", "run.ach_prepare"), lane = O.capability("backoffice", "lanes", "ach");
    const bytes = [...this.files.stored.values()].at(-1);
    if (!file || !bytes) { this.check("I9", "locked ACH produces a file", true, false, route, lane); return; }
    let parsed: ReturnType<typeof O.nacha>;
    try { parsed = O.nacha(new TextDecoder().decode(bytes)); }
    catch (error) { this.check("I9", "NACHA records and controls", "valid ACH", String(error), route, lane); return; }
    const deposits = parsed.batches.flatMap((batch) => batch.entries).filter((e) => e.amount > 0n);
    const day = O.bankDate(a.payDate, a.prepared, 1);
    this.check("I9", "effective Federal Reserve banking day", [day], [...new Set(parsed.batches.map((b) => b.effective))], route, lane);
    const expected = this.checks.filter((c) => c.end === a.end && c.locked && !c.voided).flatMap((c) => {
      const bank = this.person(c.worker).bank;
      if (!bank) return [];
      const split = bank.split ? O.cents(bank.split) : 0n;
      return [`${bank.account}:${fixed(c.net - split)}`, ...(split ? [`0002222:${fixed(split)}`] : [])];
    });
    this.check("I9", "direct deposits by account", sorted(expected), sorted(deposits.map((e) => `${e.account}:${fixed(e.amount)}`)), route, lane);
    if (!a.returned || !deposits.length) return;
    const { runId } = file;
    await this.plan(bo["backoffice.download_ach"], { runId }, "ready");
    await this.plan(bo["backoffice.mark_ach_sent"], { runId, changeId: this.press() }, "edited", "replay");
    const entry = must(deposits.find((p) => p.account === "0002222") ?? deposits[0], "ACH deposit");
    const op = bo["backoffice.reverse_payment"];
    await this.plan(op, { kind: "returned", runId, workerId: entry.worker, returnedOn: this.today(),
      reason: "R01 fixture NSF", changeId: this.press() }, "edited", "replay");
    const [saved] = await this.w.admin<{ amount: string }[]>`
      select coalesce(sum(amount),0)::text as amount from payment where parent_id is null and kind = 'ach_return'`;
    this.check("I9", "NSF reverses only returned entry", fixed(-entry.amount), fixed(O.cents(saved?.amount ?? "0")), opKey(op.name));
  }
  async vendor(a: Extract<Act, { kind: "vendor" }>) {
    const invoice = must(this.bills.get(a.invoice), a.invoice), companyId = this.clients.get(a.company);
    const op = bo["backoffice.vendor_bills"], issue = bo["backoffice.issue_vendor_bills"];
    const terms = this.workload.clients.find((c) => c.id === a.company)?.vendorTerms ?? 0;
    const { work, bonus } = this.work(a.end, this.workload.jobs.filter((j) => j.vendor === a.company));
    const amount = O.payroll(work, a.end, { bonus }).gross;
    const all = () => this.plan(op, {});
    let bills = (await all()).rows.filter((b) => b.companyId === companyId && b.weekEnding === a.end);
    if (a.issue) {
      await this.plan(issue, { billIds: bills.map((b) => b.id), changeId: this.press() }, "issued", a.mode);
      this.post(this.today(), "Vendor cost", "AP", amount);
      bills = (await all()).rows.filter((b) => b.companyId === companyId && b.weekEnding === a.end);
    }
    this.check("I7", "pending vendor AP and cash-triggered due date",
      [[fixed(amount), O.vendorDue(invoice.amounts, terms)]], bills.map((b) => [b.amount, b.dueOn]), opKey(op.name));
    if (a.pay) {
      await this.plan(bo["backoffice.pay_vendor_bills"], { companyId, billIds: bills.map((b) => b.id),
        paidOn: this.today(), reference: "Fixture ACH", changeId: this.press() }, "paid", a.mode);
      this.post(this.today(), "AP", "Cash", amount);
      this.check("I7", "vendor AP after payment", [], (await all()).rows.filter((b) => b.companyId === companyId));
    }
  }
  async run(a: Act) {
    this.step++;
    this.turn = a.kind;
    if (a.at) await this.jump(a.at);
    switch (a.kind) {
      case "record": return this.record(a);
      case "punch": return this.punch(a);
      case "approve": return this.approve(a);
      case "job-premium": case "move-site": case "rate": return this.edit(a);
      case "bill": return this.bill(a);
      case "receipt": case "undo-receipt": case "credit": case "writeoff": case "refund": return this.money(a);
      case "export": return this.export(a);
      case "pay": return this.payroll(a);
      case "tax": return this.tax(a);
      case "lock": return this.lock(a);
      case "paper-check": {
        const paid = this.checks.findLast((c) => c.worker === a.worker && c.end === a.end && c.locked && !c.voided);
        const check = must(paid, "locked paper paycheck"), op = bo["backoffice.mark_paycheck_paid_by_check"];
        await this.plan(op, { ...this.payTarget(a.client, a.end), paycheckIds: [check.id],
          checkNumber: a.number, changeId: this.press() }, "marked", a.mode);
        const [row] = await this.w.admin<{ amount: string }[]>`select sum(amount)::text as amount from payment where paycheck_id = ${check.id}::uuid`;
        this.check("I5", "paper payment equals locked net", fixed(check.net), row?.amount ?? null, opKey(op.name));
        break;
      }
      case "recover": {
        const op = bo["backoffice.resolve_overpayment"], target = this.payTarget(a.client, a.end);
        const run = await this.plan(bo["backoffice.pay_run"], target);
        const paid = must(this.checks.findLast((c) => c.worker === a.worker && c.end === a.end && c.locked && !c.voided), "paid source check");
        const { work, bonus } = this.work(a.end, this.workload.jobs.filter((j) => j.worker === a.worker));
        const amount = paid.gross - O.payroll(work, a.end, { bonus }).gross;
        const personId = this.people.get(a.worker);
        const offer = run.overpayments.find((p) => p.personId === personId);
        this.check("I5", "overpaid source week offers recovery, not a second paycheck", [0, null, fixed(amount)],
          [run.checks.length, run.issue, offer?.amountUsd ?? null], opKey(bo["backoffice.pay_run"].name));
        if (!offer?.sourceVersion) break;
        await this.plan(op, { ...target, personId, employerFein: offer.employerFein, sourceVersion: offer.sourceVersion,
          choice: "later_pay", limitUsd: a.limit, changeId: this.press() }, "edited", a.mode);
        this.recoveries.set(a.worker, { sourceEnd: a.end, sourcePayDate: paid.payDate, limit: O.cents(a.limit), balance: amount });
        break;
      }
      case "ach": return this.ach(a);
      case "vendor": return this.vendor(a);
      case "void": {
        const check = must(this.checks.findLast((c) => c.worker === a.worker && c.end === a.end && !c.voided), "check to void");
        await this.plan(bo["backoffice.void_paycheck"], { ...this.payTarget(a.client, a.end),
          paycheckId: check.id, changeId: this.press() }, "voided", a.mode);
        check.voided = true;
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
        const expected = O.payDateTotals(this.checks.filter((c) => c.locked), a.end, a.period);
        const result = await this.plan(op, { year: a.end.slice(0, 4),
          quarter: a.period === "quarter" ? O.quarterOf(a.end).at(-1) : null });
        this.check("I12", "register pay-date gross and net", [fixed(expected.gross), fixed(expected.net)],
          [result.totals.grossUsd, result.totals.netUsd], opKey(op.name));
        break;
      }
      case "certified": {
        const op = bo["backoffice.report"], job = this.job(a.job);
        const row = await this.plan(op, { view: "certified", jobId: this.card(a.job).jobId, weekEnding: a.end });
        const work = this.work(a.end, [job]).work;
        const check = must(this.checks.findLast((c) => c.worker === job.worker && c.end === a.end && !c.voided), "certified paycheck");
        const expected = O.wh347(work, a.end, check.gross, 0n, check.gross - check.net);
        if (row.view !== "certified") throw new Error("Expected certified payroll");
        const [, ...details] = O.parseCsv(csvText(row.csv));
        const columns = (kind: "straight" | "overtime") => Array.from({ length: 7 }, (_, i) =>
          expected.days.find(({ date }) => date === O.nextDay(a.end, i - 6))?.[kind] ?? "0");
        const hours = (type: "ST" | "OT") => Array.from({ length: 7 }, (_, i) =>
          O.qty(O.sum(details.filter((d) => d[7] === type).map((d) => O.q(d[8 + i] || "0")))));
        const money = details.find((d) => d[20]);
        this.check("I11", "WH-347 worked hours, gross, cash fringe, deductions and net",
          [columns("straight"), columns("overtime"), expected.earned, expected.earned, expected.fringe, expected.deductions, expected.net],
          [hours("ST"), hours("OT"), money?.[19], money?.[20], money?.[18] || "0.00", money?.[24], money?.[25]], opKey(op.name));
      }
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
    for (const action of source.acts) await sim.run(action);
  } catch (e) {
    error = e instanceof Error ? e.stack ?? e.message : String(e);
  }
  const findings = sim?.findings ?? [];
  const log = process.env.SIM_MUTATION_LOG;
  const mutationApplied = !!(job.plant && log && existsSync(log) && readFileSync(log, "utf8") === job.plant);
  if (job.plant && !mutationApplied) error ??= `${job.plant} did not transform a loaded source module`;
  console.log("SIM_RESULT " + JSON.stringify({
    ...job, stamp: O.MOCKS, status: error ? "harness" : findings.length ? "fail" : "pass", error, findings, checked: sim?.checked ?? {},
    coverage: sim?.coverage ?? {}, metrics: sim?.metrics() ?? {}, clock: sim?.probes ?? [], mutationApplied,
  }));
});
