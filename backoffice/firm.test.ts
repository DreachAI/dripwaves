import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { beforeEach, expect, test } from "vitest";
import { csvText, digest } from "@drip/base/contract";
import { id } from "@drip/base/id";
import { seal } from "@drip/base/secret";
import { CAST, STEVE, type World } from "@drip/base/testkit/world";
import { DAY_MS, HOUR_MS, MINUTE_MS, parseWallTime } from "@drip/base/time";
import { lastWeek, weekDays } from "@drip/ats/contract";
import { links, operations as ats } from "@drip/ats/routes";
import { approveHours, punch, recordHours } from "@drip/ats/server";
import { exportAccounting } from "../ops/exportAccounting.ts";
import { hours } from "../ops/hours.ts";
import { invoices } from "../ops/invoices.ts";
import { issueInvoice } from "../ops/issueInvoice.ts";
import { issuePaychecks } from "../ops/issuePaychecks.ts";
import { payRun } from "../ops/payRun.ts";
import * as W from "./world.ts";

/** Compares with expected.md. Only a mismatch here is a FAIL; any other error is a HARNESS_ERROR. */
function check(label: string, got: unknown, want: unknown) {
  try {
    expect(got).toEqual(want);
    console.log(`KEN_OK ${label} ${JSON.stringify(got)}`);
  } catch (error) {
    console.log(
      `KEN_FAIL ${expect.getState().currentTestName} ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`,
    );
    throw error;
  }
}

const OFFSET = "/work/offset";
/** Each case has its own database, so PostgreSQL can start again in the past. */
beforeEach(() => writeFileSync(OFFSET, "-30d"));

/** Moves the app's clock and PostgreSQL's together. Forward only: uuidv7() never goes back on an open connection. */
async function jump(w: World, ms: number) {
  const busy = await w.count`pg_stat_activity
    where datname = current_database() and pid <> pg_backend_pid() and state <> 'idle'`;
  assert.equal(busy, 0, "the clocks may only move while the database is idle");
  const before = w.clock.now();
  w.clock.advance(ms);
  const app = w.clock.now();
  assert.equal(app.getTime() - before.getTime(), ms, "the app clock did not move as asked");
  writeFileSync(OFFSET, `${(app.getTime() - Date.now()) / 1000}s`);
  const [sql] = await w.admin<{ clock: Date; stamp: Date }[]>`select clock_timestamp() as clock,
    uuid_extract_timestamp(uuidv7()) as stamp`;
  assert(sql);
  console.log(`KEN_CLOCK app ${app.toISOString()} sql ${sql.clock.toISOString()} uuidv7 ${sql.stamp.toISOString()}`);
  for (const at of [sql.clock, sql.stamp]) assert(Math.abs(at.getTime() - app.getTime()) < 2_000, "clocks disagree");
}

/** Sends one press twice. The second may be answered or refused, but must change no row. */
async function twice(w: World, want: string, press: () => Promise<string>) {
  const rows = () =>
    Promise.all(
      ["application", "placement", "hours", "invoice", "line", "paycheck", "payment", "change", "run"].map(
        (table) => w.admin`select ${table} as name, count(*)::int as rows,
          md5(string_agg(to_jsonb(t)::text, '' order by id)) as content from ${w.admin(table)} t`,
      ),
    );
  expect(await press()).toBe(want);
  const before = await rows();
  await press();
  check(`${want}, sent twice`, await rows(), before);
}

const ZONES = { PA: "America/New_York", CA: "America/Los_Angeles" };
const HERE = { latitude: 40, longitude: -75 };
const setWeek = (w: World, zone: string) =>
  w.seed.workspacePatch({
    time_zone: zone,
    ats: {
      week_ending: "sunday",
      timeclock: { daily_overtime_hours: null, weekly_overtime_hours: 40, breaks: "unpaid", maximum_shift_hours: 24 },
    },
  });

/** Places the worker at one client, with a link to punch and overtime billed at 1.5 and double time at 2 times the rate. */
async function place(
  w: World,
  o: { personId: string; companyId: string; state: "PA" | "CA"; pay: number; bill: number },
) {
  const { personId, companyId } = o;
  const site = { ...(o.state === "CA" ? W.SITES.ca : W.SITES.pa), ...HERE, radius_m: 100 };
  const jobId = await w.seed.job({ companyId, title: "Packer", data: { type: "contract", site } });
  const worker = { id: id(w.clock.now()), hash: "d".repeat(64) };
  const grant = { timeclock: { hash: worker.hash, person_id: personId, job_id: jobId } };
  await w.seed.card({ id: worker.id, jobId, personId, status: "sourced", data: grant });
  const dates = { placed_on: W.d(w, -30), start_on: W.d(w, -30), ends_on: W.d(w, 300), guarantee_days: 90 };
  const charges = { charge: `${o.bill}`, overtime_charge: `${o.bill * 1.5}`, double_time_charge: `${o.bill * 2}` };
  const terms = { type: "contract", ...dates, pay: `${o.pay}`, ...charges, unit: "hour", currency: "USD" };
  const fees = { fee: null, fee_percent: null, fell_off: null, splits: [{ name: "A", share: 100 }], installments: [] };
  const moves = [{ applicationId: worker.id, seen: "sourced" }];
  const move = { jobId, to: "placed", moves, rejection: null, changeId: null, placement: { ...terms, ...fees } };
  await twice(w, "moved", () => w.word(ats["ats.move"], move, STEVE));
  return { companyId, jobId, worker, revisionId: "" }; // the latest week of hours recorded
}

test("case 1: a PA week of 45 hours is paid, billed, taxed on retry, part collected and exported once", async () => {
  const w = await W.open();
  await jump(w, DAY_MS);
  const press = () => id(w.clock.now());
  const batch = "POST /payroll/v2/paychecks-batch";
  const busy = new Response(null, { status: 429, headers: { "retry-after": "1800" } });
  const vertex = W.mockVertex({ [batch]: [busy, (request: Request) => W.calculate(request)], "": [] }); // "" is any other address

  const zone = ZONES.PA;
  await setWeek(w, zone);
  const accounts = { receivable_account: "AR", revenue_account: "Revenue", tax_account: "Tax", cash_account: "Cash" };
  await w.admin`update workspace set data = jsonb_set(data, '{backoffice}', data->'backoffice' || ${w.admin.json(accounts)})
    where id = ${w.workspaceId}`;
  const [companyId, weekEnding] = [CAST.COMPANY, lastWeek(w.clock.now(), zone, "sunday")];
  const personId = await w.seed.person({ name: "Pat Example" });
  await W.seedEmployment(w, personId, { payroll: W.PAYROLL }, { hiredOn: W.d(w, -30) });
  const { jobId, worker } = await place(w, { personId, companyId, state: "PA", pay: 30, bill: 45 });
  const applicationId = worker.id;

  const shift = { kind: "typed", startTime: "08:00", endTime: "17:30", breakMinutes: 30 };
  const punches = weekDays(weekEnding)
    .slice(0, 5)
    .map((date) => ({ ...shift, date, changeId: press() }));
  const clock = async () => {
    for (const typed of punches) expect(await w.linkWord(punch, typed, worker)).toBe("recorded");
  };
  await clock();
  const contactId = await w.seed.person({ companyId, kind: "contact", name: "Approver" });
  const { url } = await w.plan(ats["ats.share_portal"], { id: press(), contactId }, STEVE);
  const client = { id: contactId, hash: digest(url?.split(".").at(-1) ?? "") };
  const approvals = [{ jobId, applicationId, weekEnding, revisionId: punches[4]?.changeId }];
  const approve = () => w.linkWord(links["ats.portal_approve"], { approvals, question: null }, client);
  expect(await approve()).toBe("approved");
  const approved = await w.plan(hours, { applicationId, weekEnding }, STEVE);
  const worked = expect.objectContaining({ state: "approved", regular: "40", overtime: "5", total: "45" });
  check("hours", approved, expect.objectContaining({ hours: [worked] }));

  const invoicedOn = W.d(w, 0);
  const billAsk = { ...(await W.ask(w, companyId, weekEnding)), changeId: press() };
  const bill = () => w.plan(issueInvoice, billAsk, STEVE);
  const { invoiceId } = await bill();
  const { issue, held } = await w.plan(payRun, { companyId, weekEnding }, STEVE);
  assert(issue, JSON.stringify(held));
  const payAsk = { changeId: press(), ...issue };
  const pay = () => w.plan(issuePaychecks, payAsk, STEVE);
  const { paycheckIds } = await pay();

  const books = async () => {
    const billed = await w.admin`select code, (data->>'quantity')::float8 as hours, amount::numeric(12,2) as usd
      from line where invoice_id is not null order by amount desc`;
    check("saved invoice lines", billed, [
      { code: "regular", hours: 40, usd: "1800.00" },
      { code: "overtime", hours: 5, usd: "337.50" },
    ]);
    const run = await w.plan(payRun, { companyId, weekEnding }, STEVE);
    const issued = await w.plan(invoices, { show: "issued" }, STEVE);
    const due = await w.plan(invoices, { weekEnding }, STEVE);
    assert(issued.status === "issued" && due.status === "invoices");
    const [counts] = await w.admin`select (select count(*)::int from invoice) as invoices,
      (select count(*)::int from paycheck) as paychecks,
      (select array_agg(kind || ' ' || amount::numeric(12,2) order by kind) from payment) as payments`;
    return {
      invoiced: issued.rows.map((row) => row.amountUsd),
      paid: run.paid.map((row) => [row.grossUsd, row.taxStatus]),
      paidLines: run.paid.flatMap((row) => row.lines.map((line) => [line.kind, Number(line.quantity), line.amount])),
      owed: due.owed.map((row) => row.owedUsd),
      ...counts,
    };
  };
  const week = {
    invoiced: ["2137.50"],
    paid: [["1425.00", "pending"]],
    paidLines: [
      ["regular", 40, "1200.00"],
      ["overtime", 5, "225.00"],
    ],
    owed: ["2137.50"],
    invoices: 1,
    paychecks: 1,
    payments: null,
  };
  check("paid and billed", await books(), week);
  await clock();
  expect([await approve(), (await bill()).invoiceId, (await pay()).paycheckIds]).toEqual([
    "approved",
    invoiceId,
    paycheckIds,
  ]);
  check("paid and billed, replayed", await books(), week);

  const taxCalls = async (label: string, wait: number, want: number) => {
    if (wait > 0) await jump(w, wait);
    await w.tick(0);
    assert.equal(vertex(""), 0, "the app called an outside address this test does not fake");
    check(`tax calls ${label}`, vertex(batch), want);
  };
  await taxCalls("at once", 0, 1);
  const [saved] = await w.admin<{ due_at: Date | null }[]>`select due_at from run where kind = 'pay_tax'`;
  const wait = saved?.due_at && (saved.due_at.getTime() - w.clock.now().getTime()) / 1000;
  check("saved tax retry, seconds away", wait, 1800);
  await taxCalls("after 29 minutes", 29 * MINUTE_MS, 1);
  check("waiting for tax", await books(), week);
  await taxCalls("after 30 minutes", MINUTE_MS, 2);
  const taxed = { ...week, paid: [["1425.00", "taxed"]] };
  check("taxed", await books(), taxed);
  await taxCalls("a day later", DAY_MS, 2);

  const paidOn = W.d(w, 0);
  const receiptAsk = { changeId: press(), invoiceId, amountUsd: "1000.00", paidOn };
  const partPaid = { ...taxed, owed: ["1137.50"], payments: ["allocation 1000.00", "receipt 1000.00"] };
  for (const label of ["receipt", "receipt, replayed"]) {
    expect(await w.word(issueInvoice, receiptAsk, STEVE)).toBe("issued");
    check(label, await books(), partPaid);
  }

  const { plain } = await w.plan(exportAccounting, { fromDay: invoicedOn, throughDay: paidOn }, STEVE);
  const file = csvText(plain).slice(1).replaceAll('"', "").split("\r\n");
  const columns = file.map((row) => row.split(",").slice(0, 4).join());
  check("accounting CSV", columns, [
    "date,account,debit,credit",
    `${invoicedOn},AR,1800.00,`,
    `${invoicedOn},Revenue,,1800.00`,
    `${invoicedOn},AR,337.50,`,
    `${invoicedOn},Revenue,,337.50`,
    `${paidOn},Cash,1000.00,`,
    `${paidOn},AR,,1000.00`,
  ]);

  const reversal = await w.word(issueInvoice, { ...receiptAsk, changeId: press(), amountUsd: "-1000.00" }, STEVE);
  expect(reversal, "receipts can now be reversed: test it against expected.md").toBe("invalid_input");
  check("a refused reversal changes nothing", await books(), partPaid);
  console.log("KEN_BLOCKED receipt reversal");
  console.log("KEN_DONE case 1");
});

interface Case {
  readonly state: "PA" | "CA";
  readonly work: readonly { pay: number; bill: number; days: readonly number[] }[]; // one client each, Monday first
  readonly gross: readonly string[];
  readonly invoices?: readonly string[];
  readonly bonus?: string;
  readonly late?: readonly number[]; // the whole week again, corrected after it was paid
  readonly contractor?: true;
}
const CASES: Readonly<Record<number, Case>> = {
  2: { state: "CA", work: [{ pay: 40, bill: 60, days: [10, 8, 8, 8, 8] }], gross: ["1720.00"], invoices: ["2580.00"] },
  3: { state: "CA", work: [{ pay: 20, bill: 30, days: [13] }], gross: ["320.00"], invoices: ["480.00"] },
  4: {
    state: "PA",
    work: [
      { pay: 20, bill: 30, days: [8, 8, 8, 1] },
      { pay: 30, bill: 45, days: [0, 0, 0, 7, 8, 5] },
    ],
    gross: ["1161.11"],
    invoices: ["750.00", "1012.50"],
  },
  5: {
    state: "PA",
    work: [{ pay: 20, bill: 30, days: [9, 9, 9, 9, 9] }],
    bonus: "100",
    gross: ["1055.56"],
    invoices: ["1425.00"],
  },
  6: {
    state: "PA",
    work: [{ pay: 25, bill: 40, days: [8, 8, 8, 8, 8] }],
    late: [8, 8, 8, 8, 8, 4],
    gross: ["1000.00", "150.00"],
  },
  7: { state: "PA", work: [{ pay: 50, bill: 75, days: [9, 9, 9, 9, 9] }], contractor: true, gross: ["2250.00"] },
  9: {
    state: "CA",
    work: [{ pay: 20, bill: 30, days: [6, 6, 6, 6, 6, 6, 9] }],
    gross: ["1000.00"],
    invoices: ["1500.00"],
  },
};

for (const [n, { state, work, gross, invoices: billed, bonus, late, contractor }] of Object.entries(CASES))
  test(`case ${n}: worked, approved, billed and paid`, async () => {
    const w = await W.open();
    const press = () => id(w.clock.now());
    const weekEnding = lastWeek(w.clock.now(), ZONES[state], "sunday");
    const monday = Date.parse(parseWallTime(`${weekDays(weekEnding)[0]}T08:00`)?.(ZONES[state]) ?? "");
    const goTo = (day: number) => jump(w, monday + day * DAY_MS - w.clock.now().getTime());
    await goTo(0);
    await setWeek(w, ZONES[state]);
    const personId = await w.seed.person({ name: "Pat Example" });
    const taxId = { sealed: seal("123456789"), last_four: "6789" };
    const contract = { payroll: { ...W.PAYROLL, is_1099: true, w4: null }, tax_id: taxId };
    await W.seedEmployment(w, personId, contractor ? contract : { payroll: W.PAYROLL }, { hiredOn: W.d(w, -30) });
    const jobs: (Case["work"][number] & Awaited<ReturnType<typeof place>>)[] = [];
    for (const terms of work) {
      const companyId = await w.seed.company({ name: `Client ${jobs.length + 1}` });
      jobs.push({ ...terms, ...(await place(w, { personId, companyId, state, ...terms })) });
    }

    for (let day = 0; day < 7; day += 1) {
      await goTo(day);
      for (const job of jobs) {
        const hours = job.days[day] ?? 0;
        if (hours === 0) continue;
        const send = (want: string, ask: object) => twice(w, want, () => w.linkWord(punch, ask, job.worker));
        const openingId = press();
        const at = { ...HERE, accuracy_m: 5 };
        await send("clocked", { kind: "in", changeId: openingId, ...at });
        const meals = state === "CA" ? Math.ceil(hours / 10) : 0; // all days here are over 5 hours; over 10 needs two
        for (let meal = 0; meal < meals; meal += 1) {
          await jump(w, 4 * HOUR_MS);
          await send("meal", { kind: "meal_start", changeId: press(), openingId, seen: 2 * meal });
          await jump(w, 30 * MINUTE_MS);
          await send("meal", { kind: "meal_end", changeId: press(), openingId, seen: 2 * meal + 1 });
        }
        await jump(w, (hours - 4 * meals) * HOUR_MS);
        job.revisionId = press();
        await send("clocked", { kind: "out", changeId: job.revisionId, openingId, ...at });
      }
    }

    const record = async (job: (typeof jobs)[number], days: readonly number[], more: object) => {
      const week = {
        previousId: job.revisionId,
        weekEnding,
        days: weekDays(weekEnding).map((_, i) => `${days[i] ?? 0}`),
      };
      job.revisionId = press();
      const ask = { applicationId: job.worker.id, changeId: job.revisionId, hours: { ...week, ...more } };
      await twice(w, "recorded", () => w.word(recordHours, ask, STEVE));
    };
    const approve = async () => {
      const approvals = jobs.map(({ worker, revisionId }) => ({ applicationId: worker.id, revisionId }));
      const ask = { changeId: press(), weekEnding, approvals };
      await twice(w, "recorded", () => w.word(approveHours, ask, STEVE));
    };
    const payTarget = { companyId: jobs[0]?.companyId, weekEnding };
    const pay = async () => {
      const { issue, held, findings } = await w.plan(payRun, payTarget, STEVE);
      assert(issue, JSON.stringify(held));
      check("no meal premium or other finding", findings, []);
      const ask = { changeId: press(), ...issue };
      await twice(w, "issued", () => w.word(issuePaychecks, ask, STEVE));
    };

    await goTo(7);
    if (bonus) for (const job of jobs) await record(job, job.days, { adjustments: [{ kind: "bonus", amount: bonus }] });
    await approve();
    for (const { companyId } of billed ? jobs : []) {
      const ask = { ...(await W.ask(w, companyId, weekEnding)), changeId: press() };
      await twice(w, "issued", () => w.word(issueInvoice, ask, STEVE));
    }
    await pay();
    if (late) {
      await goTo(8);
      for (const job of jobs) await record(job, late, {});
      await approve();
      await pay();
    }

    const total = (late ?? work.flatMap(({ days }) => days)).reduce((sum, hours) => sum + hours, 0);
    const [books] = await w.admin`select
      (select array_agg(gross::numeric(12,2)::text order by id) from paycheck) as gross,
      (select array_agg(total::numeric(12,2)::text order by id) from invoice) as invoices,
      (select sum(quantity)::float8 from hours where status = 'submitted' and pay_status = 'approved') as approved,
      (select sum((data->>'quantity')::numeric)::float8 from line
        where paycheck_id is not null and code in ('regular', 'overtime', 'itemized_overtime')) as paid,
      (select sum((data->>'quantity')::numeric)::float8 from line where invoice_id is not null) as billed`;
    const billing = { invoices: billed ?? null, billed: billed ? total : null };
    check("money and hours", books, { gross, approved: total, paid: total, ...billing });

    if (contractor) {
      const vertex = W.mockVertex({ "": [] }); // "" is any other address
      await w.tick(0);
      const { paid } = await w.plan(payRun, payTarget, STEVE);
      const got = paid.map((row) => [row.taxStatus, row.netUsd, row.lines.map((line) => [line.kind, line.amount])]);
      check("no overtime or withholding", got, [["no_withholding", "2250.00", [["regular", "2250.00"]]]]);
      check("no tax call", [vertex("POST /payroll/v2/paychecks-batch"), vertex("")], [0, 0]);
    }
    console.log(`KEN_DONE case ${n}`);
  });
