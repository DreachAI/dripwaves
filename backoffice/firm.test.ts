import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { csvText, digest } from "@drip/base/contract";
import { id } from "@drip/base/id";
import { CAST, STEVE, type World } from "@drip/base/testkit/world";
import { DAY_MS, MINUTE_MS } from "@drip/base/time";
import { lastWeek, weekDays } from "@drip/ats/contract";
import { links, operations as ats } from "@drip/ats/routes";
import { punch } from "@drip/ats/server";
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
    console.log(`KEN_FAIL ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    throw error;
  }
}

/** Moves the app's clock and PostgreSQL's together. Forward only: uuidv7() never goes back on an open connection. */
async function jump(w: World, ms: number) {
  const busy = await w.count`pg_stat_activity
    where datname = current_database() and pid <> pg_backend_pid() and state <> 'idle'`;
  assert.equal(busy, 0, "the clocks may only move while the database is idle");
  const before = w.clock.now();
  w.clock.advance(ms);
  const app = w.clock.now();
  assert.equal(app.getTime() - before.getTime(), ms, "the app clock did not move as asked");
  writeFileSync("/work/offset", `${(app.getTime() - Date.now()) / 1000}s`);
  const [sql] = await w.admin<{ clock: Date; stamp: Date }[]>`select clock_timestamp() as clock,
    uuid_extract_timestamp(uuidv7()) as stamp`;
  assert(sql);
  console.log(`KEN_CLOCK app ${app.toISOString()} sql ${sql.clock.toISOString()} uuidv7 ${sql.stamp.toISOString()}`);
  for (const at of [sql.clock, sql.stamp]) assert(Math.abs(at.getTime() - app.getTime()) < 2_000, "clocks disagree");
}

test("a PA week of 45 hours is paid, billed, taxed on retry, part collected and exported once", async () => {
  const w = await W.open();
  await jump(w, DAY_MS);
  const press = () => id(w.clock.now());
  const batch = "POST /payroll/v2/paychecks-batch";
  const busy = new Response(null, { status: 429, headers: { "retry-after": "1800" } });
  const vertex = W.mockVertex({ [batch]: [busy, (request: Request) => W.calculate(request)], "": [] }); // "" is any other address

  const zone = "America/New_York";
  const timeclock = {
    daily_overtime_hours: null,
    weekly_overtime_hours: 40,
    breaks: "unpaid",
    maximum_shift_hours: 24,
  };
  await w.seed.workspacePatch({ time_zone: zone, ats: { week_ending: "sunday", timeclock } });
  const accounts = { receivable_account: "AR", revenue_account: "Revenue", tax_account: "Tax", cash_account: "Cash" };
  await w.admin`update workspace set data = jsonb_set(data, '{backoffice}', data->'backoffice' || ${w.admin.json(accounts)})
    where id = ${w.workspaceId}`;
  const [companyId, weekEnding] = [CAST.COMPANY, lastWeek(w.clock.now(), zone, "sunday")];
  const personId = await w.seed.person({ name: "Pat Example" });
  await W.seedEmployment(w, personId, { payroll: W.PAYROLL }, { hiredOn: W.d(w, -30) });
  const jobId = await w.seed.job({ companyId, title: "Packer", data: { type: "contract", site: W.SITES.pa } });
  const worker = { id: press(), hash: "d".repeat(64) };
  const applicationId = worker.id;
  const grant = { timeclock: { hash: worker.hash, person_id: personId, job_id: jobId } };
  await w.seed.card({ id: applicationId, jobId, personId, status: "sourced", data: grant });

  const dates = { placed_on: W.d(w, -30), start_on: W.d(w, -30), ends_on: W.d(w, 300), guarantee_days: 90 };
  const rates = { pay: "30", charge: "45", overtime_charge: "67.50", unit: "hour", currency: "USD" };
  const terms = { type: "contract", ...dates, ...rates, fee: null, fee_percent: null, fell_off: null };
  const placement = { ...terms, splits: [{ name: "A", share: 100 }], installments: [] };
  const moves = [{ applicationId, seen: "sourced" }];
  const move = { jobId, to: "placed", moves, rejection: null, changeId: null, placement };
  expect(await w.word(ats["ats.move"], move, STEVE)).toBe("moved");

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
  console.log("KEN_DONE");
});
