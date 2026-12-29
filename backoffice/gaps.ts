import { getDocumentProxy, extractText } from "../../../base/node_modules/unpdf";
import * as backoffice from "@drip/backoffice/routes";
import { whoOf } from "@drip/base/account";
import { planned } from "@drip/base/op";
import { pressTool } from "@drip/base/press";
import { STEVE, STEVE_ID, wordOf } from "@drip/base/testkit/world";
import { openChat } from "@drip/harness/server";
import * as fixtures from "../../../backoffice/test/world.ts";
import * as O from "./oracle.ts";
import type { Check, Simulation } from "./sim.test.ts";
import { AI_REVIEW, ao, bo, fixed, MOCK_EMPLOYER_TAX, MOCK_TAX, must, opKey, ProductFault } from "./support.ts";
import type { Act } from "./workload.ts";

export type Gap<K extends Act["kind"]> = (s: Simulation, a: Extract<Act, { kind: K }>) => Promise<void>;
type Gaps = { [K in GapKind]: Gap<K> };
type GapKind = "report" | "release-billing" | "sick-adjust" | "unpaid-leave" | "no-meal-offer" | "give-back" | "convert"
  | "same-number" | "ach-retry" | "bank-wait" | "ach-return-again" | "new-bank" | "commissions" | "opening-release" | "opening-compare" | "opening-review" | "opening-correct"
  | "opening-tax" | "compare-payroll" | "end-early" | "new-hire" | "aca" | "eeo" | "i9-copy" | "injury" | "unemployment" | "finance"
  | "hold" | "print-checks";

type ReportAct = Extract<Act, { kind: "report" }>;
const settles = backoffice.settles, links = backoffice.links;

/** The visible words of a real PDF, on one line. */
export async function pdfWords(bytes: Uint8Array) {
  if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") throw new ProductFault("document: not a PDF");
  return (await extractText(await getDocumentProxy(bytes.slice()))).text.join(" ").replace(/\s+/g, " ");
}
const dollars = (cents: bigint) => `$${O.decimal(cents).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;

type PayStub = Extract<Awaited<ReturnType<(typeof links)["backoffice.pay_stubs"]["run"]>>, { status: "listed" }>["stubs"][number];
const stubRow = (x: PayStub) => [x.id, x.grossUsd, x.employeeTaxUsd, x.netUsd, x.ytdGrossUsd, x.ytdNetUsd, x.paid];
const taxed = (c: Check) => c.gross - c.net - c.withheld;
/** What each standing stub must say. A voided check is in nobody's year to date. */
function liveStubs(s: Simulation, worker: string) {
  const locked = (s.checksByWorker.get(worker) ?? []).filter((c) => c.locked && !c.voided);
  return locked.map((c) => {
    const year = O.payDateTotals(locked, c.payDate, "ytd"), open = c.opening?.day.slice(0, 4) === c.payDate.slice(0, 4) ? c.opening : undefined;
    return [c.id, fixed(c.gross), fixed(taxed(c)), fixed(c.net), fixed(year.gross + (open?.gross ?? 0n)), fixed(year.net + (open?.net ?? 0n)), !!c.paidOut];
  }).sort();
}
/** The worker's page. A voided stub stays there with its own figures, the day it was voided and the check that replaced it,
 *  but with no payment and no hours for the year. */
export function stubsMatch(s: Simulation, worker: string, stubs: readonly PayStub[]) {
  const key = opKey("backoffice.pay_stubs", "links"), all = (s.checksByWorker.get(worker) ?? []).filter((c) => c.locked);
  s.check("I12", `worker's stubs and year to date: ${worker}`, liveStubs(s, worker), stubs.filter((x) => !x.voided).map(stubRow).sort(), key);
  s.check("I12", `worker's voided stubs: ${worker}`, all.filter((c) => c.voided).map((c) =>
    [c.id, fixed(c.gross), fixed(taxed(c)), fixed(c.net), c.voidedOn, all.find((x) => x.end === c.end && !x.voided)?.id ?? null, null, null]).sort(),
  stubs.filter((x) => x.voided).map((x) => [x.id, x.grossUsd, x.employeeTaxUsd, x.netUsd, x.voided!.on, x.voided!.replacement?.id ?? null,
    x.paid ?? null, x.ytdHours ?? null]).sort(), key);
}

const reports: Record<ReportAct["of"], (s: Simulation, a: ReportAct) => Promise<void>> = {
  /** Approved work with no invoice yet, tax included. */
  async unbilled(s, a) {
    const op = bo["backoffice.unbilled"], client = must(s.workload.clients.find((c) => c.id === a.client), "client");
    let hours = O.q(0), ready = 0n;
    const workers = new Set<string>();
    for (const end of new Set([...s.sheets.values()].map((x) => x.end))) for (const job of s.jobsByClient.get(client.id) ?? []) {
      const { work } = s.work(end, [job]);
      // One worker a client in these cases, so one worker's tax is the invoice's tax.
      if (!work.length || s.invoiced.has(`${client.id}/${end}`)) continue;
      const price = O.billing(work, end, client.tax, client.paServiceFee ? "pa_service_fee" : "gross");
      hours = O.plus(hours, price.hours); ready += price.total; workers.add(job.worker);
    }
    const { rows } = await s.plan(op, {}, "listed");
    s.check("I2", "unbilled hours and dollars", workers.size ? [[O.qty(hours), workers.size, fixed(ready), "0.00"]] : [],
      rows.filter((r) => r.companyId === s.clients.get(client.id)).map((r) => [O.qty(O.q(r.hours)), r.workers, r.readyUsdIncludingTax,
        fixed(O.cents(r.heldUsdIncludingTax ?? "0"))]), opKey(op.name));
  },
  /** Clients whose approved hours still have to be paid: a locked paper check counts until its number is recorded. */
  async "payroll-clients"(s, a) {
    const op = bo["backoffice.payroll_clients"], end = must(a.end, "week");
    const waiting = [...s.clients].filter(([client]) => (s.jobsByClient.get(client) ?? []).some((j) => {
      const paid = s.checks.some((c) => c.worker === j.worker && c.end === end && c.paidOut && !c.voided);
      return !j.vendor && !paid && s.work(end, [j]).work.length > 0;
    })).map(([, id]) => id).sort();
    const { rows } = await s.plan(op, { weekEnding: end }, "listed");
    s.check("I6", "clients still waiting for payroll", waiting, rows.map((r) => r.companyId).sort(), opKey(op.name));
  },
  async hours(s, a) {
    const op = bo["backoffice.hours"], job = s.job(must(a.job, "job")), end = must(a.end, "week");
    const sheet = must(s.sheets.get(`${job.id}/${end}`), "hours"), total = O.qty(O.sum(sheet.days.map(O.q)));
    const week = await s.plan(op, { weekEnding: end }, "hours");
    s.check("I6", "week hours total", total, "totals" in week ? O.qty(O.q(week.totals.total)) : null, opKey(op.name));
    const one = await s.plan(op, { applicationId: s.card(job.id).id, weekEnding: end }, "placement");
    s.check("I6", "placement week is invoiced", s.invoiced.has(`${job.client}/${end}`) ? "invoiced" : "approved",
      one.status === "placement" ? one.hours.find((h) => h.weekEnding === end)?.state : null, opKey(op.name));
    const check = s.checks.findLast((c) => c.worker === job.worker && c.locked && !c.voided);
    const seen = await s.plan(op, { personId: s.people.get(job.worker) }, "paycheck");
    const paid = seen.status === "paycheck" ? seen.paycheck : null;
    s.check("I5", "latest paycheck beside the hours", check ? [check.id, fixed(check.gross), fixed(check.net), O.qty(check.hours)] : null,
      paid && [paid.id, paid.grossUsd, paid.netUsd, O.qty(O.q(paid.hours.total))], opKey(op.name));
  },
  async "po-usage"(s, a) {
    const op = bo["backoffice.po_usage"], job = s.job(must(a.job, "job"));
    const used = [...s.bills.values()].filter((b) => b.client === job.client).reduce((n, b) => n + b.subtotal, 0n);
    const { poUsage } = await s.plan(op, { jobId: s.card(job.id).jobId }, "usage");
    s.check("I2", "purchase order used", [[`PO-${job.id}`, fixed(used)]], poUsage.map((p) => [p.purchaseOrder, p.usedUsd]), opKey(op.name));
  },
  async "sales-tax"(s, a) {
    const op = bo["backoffice.sales_tax"], days = { fromDay: must(a.from, "from"), throughDay: must(a.through, "through") };
    const sums = { Sales: [0n, 0n], Credits: [0n, 0n] };
    for (const p of s.postings) if (days.fromDay <= p.day && p.day <= days.throughDay && (p.account === "Revenue" || p.account === "Tax"))
      sums[p.delta < 0n ? "Sales" : "Credits"][p.account === "Tax" ? 1 : 0]! -= p.delta;
    const { csv: [head = [], ...rows] } = await s.plan(op, days, "exported");
    const at = (row: readonly string[], name: string) => row[head.indexOf(name)] ?? "";
    const got = (type: string) => ["Taxable sales", "Sales tax"].map((name) =>
      fixed(rows.filter((r) => at(r, "Type") === type).reduce((n, r) => n + O.cents(at(r, name)), 0n)));
    // Billed amounts come from each client's own invoices and credits, tax included.
    const billed = (taxed: boolean) => s.workload.clients.filter((c) => !!c.tax === taxed).flatMap((c) => s.movements.get(c.id) ?? [])
      .filter((m) => days.fromDay <= m.day && m.day <= days.throughDay)
      .reduce((n, m) => n + (m.kind === "invoice" ? m.amount : m.kind === "credit" ? -m.amount : 0n), 0n);
    const sum = (...names: string[]) => fixed(rows.reduce((n, r) => names.reduce((m, name) => m + O.cents(at(r, name)), n), 0n));
    s.check("I3", "sales tax report ties to every taxed and untaxed client", [fixed(billed(true)), fixed(billed(false)), fixed(sums.Sales[1]! + sums.Credits[1]!)],
      [sum("Taxable sales", "Excluded employee costs", "Sales tax"), sum("Untaxed sales"), sum("Sales tax")], opKey(op.name));
    // A corrected invoice takes back its old lines under Credits; the ledger holds one net amount for it.
    const weeks = [...s.bills.values()].filter((b) => b.subtotal > 0n).map((b) => `${b.client}/${b.end}`);
    if (new Set(weeks).size === weeks.length && s.workload.clients.every((c) => c.tax && !c.paServiceFee))
      s.check("I3", "sales tax report separates sales from credits", [sums.Sales.map(fixed), sums.Credits.map(fixed)],
        [got("Sales"), got("Credits")], opKey(op.name));
  },
  async "tax-owed"(s, a) {
    const op = bo["backoffice.tax_owed"], from = must(a.from, "from"), through = must(a.through, "through");
    for (const [firm, fein] of s.firms) {
      const n = BigInt(s.checks.filter((c) => c.locked && !c.voided && from <= c.payDate && c.payDate <= through &&
        s.person(c.worker).employer === firm && !s.person(c.worker).contractor).length);
      const { total } = await s.plan(op, { employer: fein, fromDay: from, throughDay: through }, "listed");
      s.check("I5", "taxes owed on locked paychecks (tax mocked)",
        [fixed(n * MOCK_TAX), fixed(n * MOCK_EMPLOYER_TAX), fixed(n * (MOCK_TAX + MOCK_EMPLOYER_TAX))],
        [total.employeeUsd, total.employerUsd, total.totalUsd], opKey(op.name));
    }
  },
  async "credit-room"(s, a) {
    const op = bo["backoffice.preview_invoice_credit"], bill = must(s.bills.get(a.invoice ?? ""), "invoice");
    const model = must(s.invoiced.get(`${bill.client}/${bill.end}`), "invoice model");
    const { amountUsd, lines } = await s.plan(op, { invoiceId: bill.id }, "shown");
    s.check("I3", "amount still creditable", [fixed(model.subtotal), fixed(model.subtotal)],
      [amountUsd, fixed(lines.reduce((n, l) => n + O.cents(l.amountUsd), 0n))], opKey(op.name));
  },
  async "payment-preview"(s, a) {
    const op = bo["backoffice.preview_payment"], bill = must(s.bills.get(a.invoice ?? ""), "invoice"), amount = O.cents(must(a.amount, "amount"));
    const open = O.receivables(bill.amounts).ar, applied = amount < open ? amount : open;
    const shown = await s.plan(op, { companyId: s.clients.get(bill.client), invoiceIds: [bill.id], amountUsd: a.amount }, "shown");
    s.check("I4", "previewed payment split", [fixed(open), fixed(applied), fixed(amount - applied), amount > open],
      [shown.invoices[0]?.openUsd, shown.invoices[0]?.appliedUsd, shown.creditUsd, shown.line !== null], opKey(op.name));
  },
  async "refund-room"(s, a) {
    const op = bo["backoffice.preview_payment"], { ar, unapplied } = O.receivables(s.movements.get(must(a.client, "client")) ?? []);
    const shown = await s.plan(op, { companyId: s.clients.get(a.client!), mode: "refund", amountUsd: "open" }, "shown");
    // Credit covers what the client still owes before any of it goes back as cash.
    s.check("I4", "previewed refund", [fixed(ar), fixed(unapplied), fixed(unapplied > ar ? unapplied - ar : 0n)],
      [shown.invoiceOwedUsd, shown.unappliedCreditUsd, shown.refundableCreditUsd].map((v) => fixed(O.cents(v))), opKey(op.name));
  },
  async "invoice-pdf"(s, a) {
    const op = bo["backoffice.invoice_pdf"], bill = must(s.bills.get(a.invoice ?? ""), "invoice");
    const file = await s.timed(op.name, () => s.w.through(op, settles["backoffice.invoice_pdf"], { invoiceId: bill.id }, STEVE));
    if (!planned(file) || file.status !== "drawn") throw new ProductFault(`${op.name}: ${JSON.stringify(file)}`);
    const text = await pdfWords(file.file), wanted = [bill.subtotal, bill.tax, bill.subtotal + bill.tax].map(dollars);
    s.check("I2", "invoice PDF prints its subtotal, tax and total", wanted, wanted.filter((v) => text.includes(v)),
      opKey(op.name), opKey(op.name, "settles"), O.capability("ats", "lanes", "document"));
  },
  async "draft-invoice"(s, a) {
    const op = bo["backoffice.draft_invoice"], bill = must(s.bills.get(a.invoice ?? ""), "invoice");
    const contactId = await s.w.seed.person({ companyId: s.clients.get(bill.client), kind: "contact", name: "Fixture payables" });
    const email = "payables@client.example";
    await s.w.seed.identity({ personId: contactId, kind: "email", handle: email, consent: "consented" });
    await s.w.seed.mailbox(STEVE_ID, { read_at: s.w.clock.now().toISOString() });
    const input = { invoiceId: bill.id, changeId: s.press(), draftId: s.press(), contactId, email, cc: [] };
    const send = () => s.timed(op.name, () => s.w.through(op, settles["backoffice.draft_invoice"], input, STEVE));
    const first = await send();
    if (!planned(first)) throw new ProductFault(`${op.name}: ${JSON.stringify(first)}`);
    await send();
    const saved = await s.w.admin<{ body: string; files: { name: string }[] }[]>`
      select data->>'body' as body, data->'files' as files from activity where id = ${input.draftId}::uuid`;
    s.check("I4", "one drafted invoice email with its total and PDF", [[fixed(bill.subtotal + bill.tax), 1]],
      saved.map((r) => [r.body.match(/Invoice total: USD ([\d.,]+\.\d{2})/)?.[1]?.replace(",", ""), r.files?.filter((f) => f.name.endsWith(".pdf")).length]),
      opKey(op.name), opKey(op.name, "settles"));
    const drawn = [...s.files.stored].filter(([key]) => key.includes(`/message/${input.draftId}/`)).map(([, bytes]) => bytes);
    const total = dollars(bill.subtotal + bill.tax);
    s.check("I2", "the PDF on the drafted email prints the invoice total", [true],
      await Promise.all(drawn.map(async (bytes) => (await pdfWords(bytes)).includes(total))), O.capability("backoffice", "lanes", "invoice"));
  },
  async "portal-invoices"(s, a) {
    const bill = must(s.bills.get(a.invoice ?? ""), "invoice"), link = await s.portal(must(a.client, "client"), ["invoices"]);
    const list = links["backoffice.portal_invoices"], pdf = links["backoffice.portal_invoice_pdf"];
    const { detail } = await s.plan(list, { invoiceId: bill.id }, "listed", undefined, link);
    const model = [bill.subtotal, bill.tax, bill.subtotal + bill.tax].map(fixed);
    s.check("I2", "client portal shows the issued invoice", model,
      detail && [detail.subtotalUsd, detail.taxUsd, detail.totalUsd], opKey(list.name, "links"));
    const { form } = await s.plan(pdf, { invoiceId: bill.id }, "invoice", undefined, link);
    s.check("I2", "client portal PDF is the issued invoice", model, [form.subtotalUsd, form.taxUsd, form.totalUsd], opKey(pdf.name, "links"));
  },
  async "download-accounting"(s, a) { await s.export({ from: must(a.from, "from"), through: must(a.through, "through") }, true); },
  /** The worker's own page: every locked check, with totals up to its pay date. The office opens the same stubs one by one. */
  async stubs(s, a) {
    const op = links["backoffice.pay_stubs"], one = bo["backoffice.pay_stub"], { worker } = s.job(must(a.job, "job")), card = s.card(a.job!);
    await s.w.seed.signedIn(card.id, card.link.hash);
    const { stubs } = await s.plan(op, { page: { take: 50 } }, "listed", undefined, card.link);
    stubsMatch(s, worker, stubs);
    const office: PayStub[] = [];
    for (const c of (s.checksByWorker.get(worker) ?? []).filter((x) => x.locked)) {
      if (c.voided) await s.denied(one, { paycheckId: c.id }, "file_unknown", { label: "the office opens no stub of a voided check", invariant: "I12" });
      else office.push((await s.plan(one, { paycheckId: c.id }, "shown")).stub);
    }
    s.check("I12", `the office's stubs and year to date: ${worker}`, liveStubs(s, worker), office.map(stubRow).sort(), ...(office.length ? [opKey(one.name)] : []));
  },
  async "w4-copy"(s, a) {
    const op = links["backoffice.worker_w4"], { link } = s.card(must(a.job, "job"));
    await s.plan(op, { action: "request", id: s.press() }, "requested", "replay", link);
    for (let i = 0; i < 4; i++) await s.w.tick(0);
    const { w4Signed } = await s.plan(links["backoffice.worker_payroll"], {}, "shown", undefined, link);
    const copy = w4Signed?.copy;
    if (!copy?.runId || !copy.pressId) throw new ProductFault(`${op.name}: no copy after the export ran: ${JSON.stringify(copy)}`);
    const ready = await s.plan(op, { action: "download", id: copy.pressId, runId: copy.runId }, "ready", undefined, link);
    const bytes = "run" in ready ? s.files.stored.get(ready.run.file_key) : undefined;
    const text = bytes ? await pdfWords(bytes) : "";
    s.check("I5", "worker's W-4 copy is the signed form", [true, true], [text.includes("W-4"), text.includes("10.00")],
      opKey(op.name, "links"), O.capability("ats", "routes", "run.export"));
  },
  async "ai-review"(s, a) {
    const op = bo["backoffice.review_pay_run_hours"], target = s.payTarget(must(a.client, "client"), must(a.end, "week"));
    const show = () => s.plan(bo["backoffice.pay_run"], target), asked = "POST /v1/chat/completions";
    const saved = () => s.w.admin<{ company: string; week: string; status: string }[]>`
      select data->>'company_id' as company, data->>'week_ending' as week, status from run where kind = 'pay_review'`;
    const offer = (await show()).reviewOffer;
    if (!offer) throw new ProductFault(`${op.name}: no review offer`);
    await s.plan(op, offer, "requested", "replay");
    for (let i = 0; i < 4; i++) await s.w.tick(0);
    // What we ask and save is ours to check. The answer is a fake's, so none of this earns PROVEN.
    const weeks = new Map<string, O.Q>();
    for (const x of s.sheets.values()) if (x.approved && x.end === a.end && s.job(x.job).client === a.client) {
      const { worker } = s.job(x.job);
      weeks.set(worker, O.plus(weeks.get(worker) ?? O.q(0), O.sum(x.days.map(O.q))));
    }
    const sent = s.vertex.sent(asked).map((body) => (JSON.parse(body) as { messages: { content: string }[] }).messages.map((m) => m.content).join("\n"))
      .filter((text) => text.includes("Review payroll hours"));
    const data = sent.map((text) => JSON.parse(must(/<data>(.*)<\/data>/s.exec(text)?.[1], "review data")) as { workers: { personId: string; hours: string }[] });
    s.check("I6", "the review asks once, for every worker's exact hours", [[...weeks].map(([w, h]) => [s.people.get(w), O.qty(h)]).sort()],
      data.map((d) => d.workers.map((w) => [w.personId, O.qty(O.q(w.hours))]).sort()));
    s.check("I6", "one review is saved for the client's week", [{ company: target.companyId, week: a.end, status: "done" }], (await saved()).map((row) => ({ ...row })));
    s.check("I6", "the fake's answer reaches the screen", AI_REVIEW, (await show()).review?.answer?.summary ?? null);
    s.mark(O.capability("backoffice", "routes", "run.pay_review"), "MOCKED (not proven)");
  },
};

const usd = (value: string | null | undefined) => value == null ? null : fixed(O.cents(value));
const ticks = async (s: Simulation, n = 4) => { for (let i = 0; i < n; i++) await s.w.tick(0); };
/** The opening file that covers this job's worker, as the opening screens address it. */
function openingOf(s: Simulation, job: string) {
  const { worker } = s.job(job), fein = must(s.firms.get(s.person(worker).employer), "employer number");
  const file = must(s.openingFiles.get(fein), "opening file");
  return { worker, file, who: { fein, versionId: file.versionId, personId: must(s.people.get(worker), worker) } };
}
/** Locked pay this year after the old provider stopped. */
const paidSince = (s: Simulation, worker: string, cutoff: string) => (s.checksByWorker.get(worker) ?? [])
  .filter((c) => c.locked && !c.voided && c.payDate > cutoff && c.payDate.slice(0, 4) === cutoff.slice(0, 4)).reduce((n, c) => n + c.gross, 0n);
type Reviewed = { before: { grossUsd: string }; after: { grossUsd: string }; corrected: unknown; seen: string };
async function correct(s: Simulation, job: string, wages: string, reviewed: Reviewed, mode: Act["mode"], ...proved: string[]) {
  const op = bo["backoffice.correct_payroll_opening"], view = bo["backoffice.payroll_opening_correction"];
  const { worker, file, who } = openingOf(s, job), gross = O.cents(wages), paid = paidSince(s, worker, file.cutoff);
  s.check("I12", "opening correction moves year-to-date pay by exactly the difference",
    [fixed((s.openings.get(worker)?.gross ?? 0n) + paid), fixed(gross + paid)], [usd(reviewed.before.grossUsd), usd(reviewed.after.grossUsd)], ...proved);
  const input = { ...who, corrected: reviewed.corrected, seen: reviewed.seen, reason: "Provider's final register", changeId: s.press() };
  await s.plan(op, input, "edited", mode);
  await s.denied(op, { ...input, changeId: s.press() }, "conflict", { label: "a correction reviewed before the last one is refused" });
  const shown = await s.plan(view, who, "shown");
  s.check("I12", "opening correction is kept with its reason", [fixed(gross), ["Provider's final register"]],
    shown.status === "shown" && "current" in shown ? [usd(shown.current.ytd.gross_usd), shown.history.map((h) => h.reason)] : null, opKey(op.name));
  s.openings.set(worker, { day: file.cutoff, gross, net: O.openingFigures(gross).net });
}

export const gaps: Gaps & Partial<Record<Exclude<Act["kind"], GapKind>, undefined>> = {
  async "sick-adjust"(s, a) {
    const op = bo["backoffice.adjust_sick_balance"], list = bo["backoffice.sick_leave"];
    const worker = s.person(a.worker), personId = must(s.people.get(a.worker), a.worker);
    const fein = `${worker.sick?.place === "NY" ? "NY:" : ""}${s.firms.get(worker.employer)}`;
    const changeId = s.press();
    const input = { personId, fein, changeId, effective_on: a.day, hours: a.hours, reason: "Fixture correction" };
    if (a.refused) return s.denied(op, input, a.refused);
    await s.plan(op, input, "added", a.mode);
    const changes = s.sickChanges.get(a.worker) ?? [];
    changes.push({ date: a.day, hours: a.hours });
    s.sickChanges.set(a.worker, changes);
    const { rows } = await s.plan(list, { personId }, "listed");
    s.check("I6", "sick adjustment ledger", changes.map((c) => [c.date, O.qty(O.q(c.hours)), "Fixture correction"]),
      rows.flatMap((row) => row.adjustments).map((row) => [row.effective_on, O.qty(O.q(row.hours)), row.reason]),
      opKey(op.name), opKey(list.name));
  },
  async "unpaid-leave"(s, a) {
    const op = ao["ats.record_leave"], leaveId = s.press(), applicationId = s.card(a.job).id;
    const to = { type: a.type, first_day: a.from, last_day: a.through };
    const input = { applicationId, changeId: s.press(), leave: { id: leaveId, to, seen: null } };
    if (a.refused) return s.denied(op, input, a.refused);
    await s.plan(op, input, "recorded", a.mode);
    const [saved] = await s.w.admin<{ leaves: object[] }[]>`
      select data->'unpaid_leave' as leaves from application where id = ${applicationId}::uuid`;
    s.check("I6", "unpaid leave is saved once with its dates", [{ id: leaveId, ...to }], saved?.leaves ?? null, opKey(op.name));
  },
  async "no-meal-offer"(s, a) {
    const job = s.job(a.job), op = bo["backoffice.pay_run"];
    const run = await s.plan(op, s.payTarget(job.client, a.end));
    s.check("I1", `no California meal premium offered in ${job.state}`, [],
      run.findings.flat().filter((f) => f.personId === s.people.get(job.worker) && f.meal).map((f) => f.meal!.workday), opKey(op.name));
  },
  async "give-back"(s, a) {
    const op = bo["backoffice.give_back_deduction"], target = s.payTarget(a.client, a.end);
    const check = s.checks.findLast((c) => c.worker === a.worker && c.end === a.end && c.locked && !c.voided);
    if (!check) { s.blockedActs.push({ step: s.step, cause: "no locked paycheck to give back from" }); return; }
    const offers = async () => (await s.plan(bo["backoffice.pay_run"], target)).paid.find((p) => p.id === check.id)?.giveBacks ?? [];
    const [offer] = await offers();
    if (!offer) throw new ProductFault(`${op.name}: no give-back offer on a locked after-tax deduction`);
    const input = { ...target, changeId: s.press(), paycheckId: check.id, deductionId: offer.deductionId,
      amountUsd: a.amount, waitingIds: offer.waitingIds };
    if (a.refused) return s.denied(op, input, a.refused);
    await s.plan(op, input, "edited", a.mode);
    const [after] = await offers();
    s.check("I5", "deduction give-back waits for the next check", fixed(O.cents(a.amount)), after?.waitingUsd ?? null, opKey(op.name));
    s.givingBack.set(a.worker, O.cents(a.amount));
  },
  async "same-number"(s, a) {
    const op = bo["backoffice.edit_payroll"], route = O.capability("backoffice", "routes", "run.tax_match");
    const { worker, client } = s.job(a.job), other = s.job(a.other).worker, target = s.payTarget(client, a.end);
    const number = (name: string) => String(123450001 + s.workload.workers.findIndex((w) => w.id === name));
    const save = async (taxId: string) => {
      await s.plan(op, { changeId: s.press(), personId: s.people.get(worker), fein: s.firms.get(s.person(worker).employer),
        payroll: { is_1099: false, home_address: fixtures.PAYROLL.home_address, w4: fixtures.PAYROLL.w4 }, taxId, bankAccount: null, seen: null }, "edited");
      await ticks(s);
      const run = await s.plan(bo["backoffice.pay_run"], target);
      return run.held.flat().filter((h) => /same Social Security number/.test(h.reason)).map((h) => h.personId).sort();
    };
    s.check("I5", "two workers with one Social Security number are both held", [worker, other].map((w) => s.people.get(w)).sort(),
      await save(number(other)), route, opKey(op.name));
    s.check("I5", "nobody is held once the number is put right", [], await save(number(worker)), route, opKey(op.name));
  },
  async "ach-retry"(s, a) {
    const op = bo["backoffice.retry_ach"], target = s.payTarget(a.client, a.end);
    const runId = must(s.achIds.get(`${a.client}/${a.end}`), "ACH lock"), input = { ...target, runId };
    const state = async () => (await s.w.admin<{ status: string; file: string | null }[]>`
      select status, data->>'blob_key' as file from run where request_key = ${runId}`)[0];
    await s.w.seed.workspacePatch({ ach_company_name: null });
    await ticks(s);
    s.check("I9", "no bank file without the firm's bank settings", { status: "failed", file: null }, await state());
    await s.denied(op, input, "conflict", { label: "retry waits for the bank settings", invariant: "I9" });
    await s.w.seed.workspacePatch(fixtures.ACH);
    const { achRetryOffers } = await s.plan(bo["backoffice.pay_run"], target);
    s.check("I9", "failed bank file offers one retry", [input], achRetryOffers, opKey(op.name));
    await s.plan(op, input, "edited");
    await ticks(s);
    s.check("I9", "retried bank file is made once", "done", (await state())?.status, opKey(op.name));
    await s.denied(op, input, "conflict", { label: "a finished bank file cannot be retried", invariant: "I9" });
  },
  /** Before the bank has had its days to reject a test payment, no money may go to the account. */
  async "bank-wait"(s, a) {
    await ticks(s);
    const [run] = await s.w.admin<{ file: string | null; approved: string[] }[]>`select data->>'blob_key' as file, data->'approved_ids' as approved
      from run where request_key = ${must(s.achIds.get(`${a.client}/${a.end}`), "ACH lock")}`;
    s.check("I9", "no money goes to an account the bank is still testing", { file: null, approved: [] }, run, opKey("backoffice.lock_paychecks"));
  },
  async "ach-return-again"(s, a) {
    const op = bo["backoffice.reverse_payment"], runId = must(s.achIds.get(`${a.client}/${a.end}`), "ACH lock");
    const run = await s.plan(bo["backoffice.pay_run"], s.payTarget(a.client, a.end));
    const entry = must(run.register.achFiles.find((f) => f.runId === runId)?.entries?.[0], "bank entry");
    const check = must(s.checks.findLast((c) => c.client === a.client && c.end === a.end && c.locked && !c.voided), "returned paycheck");
    s.check("I9", "a returned deposit is owed again", fixed(check.net), run.paid.find((p) => p.id === check.id)?.owedUsd ?? null, opKey(op.name));
    await s.denied(op, { kind: "returned", runId, workerId: entry.workerId, returnedOn: s.today(), reason: "R01 fixture NSF", changeId: s.press() },
      "conflict", { label: "one bank entry comes back once", invariant: "I9" });
  },
  async "new-bank"(s, a) {
    const op = bo["backoffice.edit_payroll"], worker = s.person(a.worker), personId = s.people.get(a.worker);
    await s.plan(op, { changeId: s.press(), personId, fein: s.firms.get(worker.employer), taxId: null, seen: null,
      payroll: { is_1099: false, home_address: fixtures.PAYROLL.home_address, w4: fixtures.PAYROLL.w4 },
      bankAccount: { routing: a.routing, account: a.account, type: "checking" } }, "edited");
    s.workers.set(a.worker, { ...worker, bank: { account: a.account, routing: a.routing } });
  },
  async commissions(s, a) {
    const op = bo["backoffice.commissions"], plan = must(s.workload.commissions, "commission split");
    const inside = (day: string) => a.from <= day && day <= a.through;
    // Hours earn on what a client is billed without sales tax, less the wages of that week. A credit takes its part back.
    const hours = [...s.bills.values()].filter((b) => s.invoiced.has(`${b.client}/${b.end}`) && inside(b.amounts[0]!.day)).map((b) => b.subtotal -
      (b.subtotal < 0n ? 0n : s.checks.filter((c) => c.client === b.client && c.end === b.end && c.locked && !c.voided).reduce((n, c) => n + c.gross - c.reimburse, 0n)));
    const fees = s.placementFees.filter((f) => inside(f.day)).map((f) => f.amount);
    const shown = await s.plan(op, { fromDay: a.from, throughDay: a.through }, "commissions");
    if (a.unpaid) {
      s.check("I2", "nothing is earned on hours nobody is paid for", [plan.map(() => "Not paid yet"), plan.map(() => null)],
        [shown.missing.map((m) => m.reason), shown.csv.slice(1).map((row) => row[7])], opKey(op.name));
      return;
    }
    const earned = (rows: readonly bigint[], rate: string, share: number) => rows.map((basis) => O.commission(basis, rate, share));
    const total = (rows: readonly bigint[]) => fixed(rows.reduce((n, v) => n + v, 0n));
    const lines = plan.flatMap(({ who, share, rate }) => [["fee", fees], ["hours", hours]].flatMap(([kind, rows]) => (rows as bigint[]).map((basis) =>
      [kind, fixed(basis), who, String(share), rate, fixed(O.commission(basis, rate, share))].join(" "))));
    s.check("I2", "every commission line: amount, recruiter, share, rate and dollars", lines.sort(),
      shown.csv.slice(1).map((row) => [row[1], fixed(O.cents(row[2] ?? "0")), row[4], row[5], row[6], row[7]].join(" ")).sort(), opKey(op.name));
    s.check("I2", "commission by recruiter: fees, hours and total", plan.map(({ who, share, rate }) =>
      [who, total(earned(fees, rate, share)), total(earned(hours, rate, share)), total(earned([...fees, ...hours], rate, share))]).sort(),
    shown.currencies.flatMap((c) => c.recruiters.map((r) => [r.recruiter, r.fees, r.hours, r.commission])).sort(), opKey(op.name));
    s.check("I2", "no commission is left unresolved", [], shown.missing.map((m) => m.reason), opKey(op.name));
  },
  async "opening-release"(s, a) {
    const op = bo["backoffice.release_opening_week"], { who } = openingOf(s, a.job), target = s.payTarget(s.job(a.job).client, a.end);
    const show = async () => {
      const run = await s.plan(bo["backoffice.pay_run"], target);
      return [run.held.flat().filter((h) => h.personId === who.personId && h.opening).map((h) => h.opening!.missing),
        run.checks.filter((c) => c.personId === who.personId).length];
    };
    s.check("I12", a.covered ? "a week the old provider paid is not paid twice" : "a worker missing from the opening file is held",
      [[!a.covered], 0], await show(), opKey("backoffice.pay_run"));
    if (a.covered) return;
    await s.plan(op, { ...who, ...target, changeId: s.press() }, "edited", a.mode);
    s.check("I12", "a released week is payable once", [[], 1], await show(), opKey(op.name));
  },
  async "opening-compare"(s, a) {
    const compare = bo["backoffice.compare_payroll_opening"], confirm = bo["backoffice.confirm_payroll_opening"];
    const { worker, file, who: { fein, versionId } } = openingOf(s, a.job), { gross } = must(s.openings.get(worker), "opening money");
    const { wages, tax } = O.openingFigures(gross).social;
    const filed = (wagesUsd: bigint) => ({ fein, versionId, workers: file.workers, filed: { federal: {
      period: { fromDay: `${file.cutoff.slice(0, 5)}10-01`, throughDay: file.cutoff },
      figures: { social_security: { wagesUsd: fixed(wagesUsd), taxUsd: fixed(tax) } } }, states: {} } });
    const wrong = await s.plan(compare, filed(wages + 1n), "shown"), right = await s.plan(compare, filed(wages), "shown");
    s.check("I12", "opening agrees with the filed return to the cent", [1, 0], [wrong.comparison.differences, right.comparison.differences], opKey(compare.name));
    await s.denied(confirm, { ...filed(wages), changeId: s.press(), seen: wrong.seen }, "conflict", { label: "confirming figures that were not compared" });
    await s.plan(confirm, { ...filed(wages), changeId: s.press(), seen: right.seen }, "edited", "replay");
    const [saved] = await s.w.admin<{ wages: string }[]>`select data#>>'{payroll_opening,confirmation,filed,federal,figures,social_security,wagesUsd}' as wages
      from account where id = ${s.employerIds.get(s.person(worker).employer)!}::uuid`;
    s.check("I12", "confirmed filing figures are saved", fixed(wages), saved?.wages ?? null, opKey(confirm.name));
  },
  /** A worker the file left out, who has already been paid here: their old wages arrive as a reviewed correction. */
  async "opening-review"(s, a) {
    const op = bo["backoffice.review_payroll_opening"], { worker, who, file } = openingOf(s, a.job);
    await s.taxIdLane();
    const reviewed = await s.timed(op.name, () => s.w.through(op, settles["backoffice.review_payroll_opening"],
      { ...who, csv: s.openingCsv(worker, O.cents(a.wages)) }, STEVE));
    if (!planned(reviewed)) throw new ProductFault(`${op.name}: ${JSON.stringify(reviewed)}`);
    await correct(s, a.job, a.wages, reviewed as unknown as Reviewed, undefined, opKey(op.name), opKey(op.name, "settles"));
    file.workers++;
  },
  async "opening-correct"(s, a) {
    const view = bo["backoffice.payroll_opening_correction"], { who } = openingOf(s, a.job);
    const listed = await s.plan(view, { fein: who.fein, versionId: who.versionId }, "listed");
    s.check("I12", "workers whose opening can be corrected", true, listed.status === "listed" && listed.workers.some((w) => w.personId === who.personId), opKey(view.name));
    const shown = await s.plan(view, who, "shown");
    if (shown.status !== "shown" || !("current" in shown)) throw new ProductFault(`${view.name}: no opening to correct`);
    const gross = O.cents(a.wages), { net, taxes } = O.openingFigures(gross);
    const figures = {
      gross_usd: fixed(gross), net_usd: fixed(net), compensations: shown.current.ytd.compensations.map(() => fixed(gross)),
      taxes: shown.current.ytd.taxes.map(({ code }) => {
        const [, tax, taxable] = must(taxes.find(([name]) => name === code), code);
        return { tax_amount_usd: fixed(tax), taxable_wages_usd: fixed(taxable), adjusted_gross_usd: fixed(gross) };
      }),
    };
    const reviewed = await s.plan(view, { ...who, revisionId: shown.revisionId, figures: { ytd: figures, qtd: figures } }, "shown");
    await correct(s, a.job, a.wages, reviewed as unknown as Reviewed, a.mode, opKey(view.name));
  },
  /** The tax itself is mocked. What the product tells the provider about earlier wages is not. */
  async "opening-tax"(s, a) {
    const { worker, file } = openingOf(s, a.job), open = s.openings.get(worker)?.gross ?? 0n;
    s.check("I12", `year-to-date Social Security wages sent to the tax provider: ${worker}`,
      [fixed(open + paidSince(s, worker, file.cutoff))], s.taxAsks.map((n) => fixed(O.cents(n.toFixed(2)))));
  },
  async "compare-payroll"(s, a) {
    const op = bo["backoffice.compare_payroll"], target = { ...s.payTarget(a.client, a.end), payDate: a.payDate };
    const run = await s.plan(bo["backoffice.pay_run"], target);
    const before = await s.w.count`paycheck`;
    const plan = await s.timed(op.name, () => s.w.through(op, settles["backoffice.compare_payroll"], { ...target, seen: run.seen }, STEVE));
    if (!planned(plan) || plan.status !== "compared") throw new ProductFault(`${op.name}: ${JSON.stringify(plan)}`);
    const expected = [...new Set((s.jobsByClient.get(a.client) ?? []).map((j) => j.worker))].map((worker) => {
      const gross = O.cents(O.sum(s.pieces(s.person(worker), a.end).map((p) => p.exact)));
      return [s.people.get(worker), fixed(gross), fixed(MOCK_TAX), fixed(MOCK_EMPLOYER_TAX), "0.00", fixed(gross - MOCK_TAX)];
    });
    s.check("I5", "dry-run payroll agrees and issues nothing (tax mocked)", [expected, before], [plan.checks.map((c) =>
      [c.personId, usd(c.grossUsd), usd(c.employeeTaxUsd), usd(c.employerTaxUsd), usd(c.deductionsUsd), usd(c.netUsd)]),
      await s.w.count`paycheck`], opKey(op.name), opKey(op.name, "settles"));
  },
  async "end-early"(s, a) {
    const op = ao["ats.end_placement"], { id: applicationId, jobId } = s.card(a.job);
    const agentId = await s.w.seed.account({ kind: "agent", handle: "agent:fixture-end", ownerId: STEVE_ID,
      data: { name: "Harbor", color: 0, owner_only: true } });
    await s.w.plan(openChat, { id: s.press(), agentId, scope: "dm" }, STEVE);
    const { record } = await s.plan(ao["ats.placement"], { placedApplicationId: applicationId });
    const { start_on, ends_on, fell_off } = must(record.placement, "placement");
    const reported = await s.plan(op, { intent: "report", jobId, applicationId, changeId: s.press(), seenWindow: { start_on, ends_on, fell_off },
      cause: a.cause }, "ended", a.mode);
    const reportId = must("earlyEndResult" in reported ? (reported.earlyEndResult as { reportId?: string } | null)?.reportId : null, "early end report");
    const { approvalPreview } = await s.plan(ao["ats.placement"], { placedApplicationId: applicationId, earlyEnd: { jobId, reportId } });
    await s.plan(op, must(approvalPreview, "early end approval").approval.input, "ended", a.mode);
    const [saved] = await s.w.admin<{ until: string; cause: string }[]>`select ends_on::text as until, data#>>'{fell_off,cause}' as cause
      from placement where application_id = ${applicationId}::uuid order by id desc limit 1`;
    s.check("I13", "an early end closes the assignment today with its cause", { until: s.today(), cause: a.cause }, saved, opKey(op.name));
  },
  async "new-hire"(s, a) {
    const op = ao["ats.new_hire"], [[, fein]] = [...s.firms] as [[string, string]];
    const input = { fromDay: a.from, throughDay: a.through }, id = s.press();
    await s.plan(op, { action: "request", id, ...input, file: { state: a.state, fein } }, "requested", "replay");
    await ticks(s);
    const [run] = await s.w.admin<{ id: string }[]>`select id::text from run where request_key = ${`export:${id}`}`;
    const ready = await s.plan(op, { action: "download", ...input, runId: must(run, "new-hire run").id }, "ready");
    const bytes = "run" in ready ? s.files.stored.get(ready.run.file_key) : undefined;
    if (!bytes) throw new ProductFault(`${op.name}: no file was stored`);
    const [head = [], ...rows] = O.parseCsv(new TextDecoder().decode(bytes));
    const at = (row: string[], name: string) => row[head.indexOf(name)];
    const hired = a.from <= s.hiredOn && s.hiredOn <= a.through;
    s.check("I13", "new-hire file has each employee once and no contractor",
      s.workload.workers.flatMap((w, i) => hired && !w.contractor ? [[String(123450001 + i), w.id, "Morgan", s.hiredOn, fein]] : []),
      rows.map((r) => [at(r, "employee SSN")?.replaceAll("-", ""), at(r, "first name"), at(r, "last name"), at(r, "first day of work"), at(r, "employer FEIN")]).sort(),
      opKey(op.name));
  },
  async aca(s, a) {
    const op = ao["ats.aca_people"], from = `${s.hiredOn.slice(0, 7)}-01`;
    const month = (day: string, n: number) => { const d = new Date(day); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
    const measured = month(from, s.hiredOn === from ? 0 : 1);
    await s.w.seed.workspacePatch({ ats: { week_ending: "sunday", timeclock: { daily_overtime_hours: null, weekly_overtime_hours: 40, breaks: "unpaid", maximum_shift_hours: 24 },
      aca: { standard_start: "2026-01-01", measurement: 3, administrative: 30, stability: 6 } } });
    const { rows } = await s.plan(op, { from: a.month, until: month(a.month, 1), page: { take: 50 } }, "listed");
    s.check("I13", "ACA full-time status from approved hours", s.workload.workers.map((w) => {
      const jobs = new Set((s.jobsByWorker.get(w.id) ?? []).map((j) => j.id));
      const days = [...s.sheets.values()].filter((x) => x.approved && jobs.has(x.job))
        .flatMap((x) => x.days.map((h, i) => ({ date: O.nextDay(x.end, i - 6), hours: O.q(h) })));
      return [s.people.get(w.id), O.acaFullTime(days, measured, month(measured, 3), 3), s.hiredOn];
    }).sort(), rows.map((r) => [r.person_id, r.full_time, r.aca_hire_on]).sort(), opKey(op.name));
  },
  async eeo(s, a) {
    const op = ao["ats.eeo_report"], { eeo } = await s.plan(op, { weekEnding: a.end }, "reported");
    const contractors = s.workload.workers.filter((w) => w.contractor).length;
    s.check("I13", "EEO-1 snapshot counts employees and leaves contractors out", [s.workload.workers.length - contractors, contractors],
      [eeo.rows.reduce((n, r) => n + r.count, 0), Number(/Left out: (\d+) contractor/.exec(eeo.note)?.[1])], opKey(op.name));
    await s.denied(op, { weekEnding: "2026-06-14" }, "invalid_input", { label: "EEO-1 outside October to December" });
  },
  async "i9-copy"(s, a) {
    const op = ao["ats.export_i9"], form = { personId: s.people.get(s.job(a.job).worker), applicationId: s.card(a.job).id }, id = s.press();
    const asked = await s.plan(op, { ...form, id, action: "request" }, "requested", "replay");
    await ticks(s);
    const ready = await s.plan(op, { ...form, id, action: "download", runId: "runId" in asked ? asked.runId : null }, "ready");
    const bytes = "run" in ready ? s.files.stored.get(ready.run.file_key) : undefined, text = bytes ? await pdfWords(bytes) : "";
    s.check("I13", "I-9 copy carries the worker's signature and document", [true, true], [text.includes("Alex Morgan"), text.includes("123456789A1")], opKey(op.name));
  },
  async injury(s, a) {
    const op = ao["ats.record_claim"], list = ao["ats.injury_claims"], card = s.card(a.job), claimId = s.press();
    const open = { incident_on: a.day, description: "Cut hand", body_part: "Hand", lost_time: true, claim_number: null, status: "open" };
    const closed = { ...open, claim_number: "WC-1", status: "closed" };
    const save = (to: object, seen: object | null) => ({ applicationId: card.id, changeId: s.press(), claim: { id: claimId, to, seen } });
    await s.plan(op, save(open, null), "recorded", a.mode);
    await s.plan(op, save(closed, open), "recorded", a.mode);
    await s.denied(op, save(closed, open), "conflict", { label: "an edit made from an old copy" });
    const read = async (from: string, until: string) => (await s.plan(list, { from, until }, "exported")).rows.slice(1);
    s.check("I13", "injury report has the claim once, inside its dates", [[[card.id, a.day, "Cut hand", "Hand", "Yes", "WC-1", "closed"]], []],
      [(await read(a.day, O.nextDay(a.day, 1))).map((r) => [r[0], ...r.slice(5)]), await read(O.nextDay(a.day, 1), O.nextDay(a.day, 9))],
      opKey(op.name), opKey(list.name));
  },
  async unemployment(s, a) {
    const save = bo["backoffice.save_unemployment_claim"], draft = bo["backoffice.draft_unemployment_response"];
    const { worker, id: job } = s.job(a.job), personId = s.people.get(worker), changeId = s.press();
    const [placement] = await s.w.admin<{ id: string }[]>`select id::text from placement where application_id = ${s.card(job).id}::uuid order by id desc limit 1`;
    const claim = { placement_id: must(placement, "placement").id, claim_number: `UC-${a.through}`, state: "PA", received_on: s.today(),
      reply_by: O.nextDay(s.today(), 10), status: "open" };
    const told = await pressTool({ sql: s.w.worker.sql, catalog: s.w.worker.catalog, clock: s.w.clock, who: whoOf("user", STEVE, s.w.workspaceId) }, save,
      { input: { personId, changeId, claim, notice: { name: "State notice.pdf", data: { text: "%PDF-1.4 state notice" } } } });
    if (!told.ok) throw new ProductFault(`${save.name}: ${JSON.stringify(told)}`);
    const notice = await s.plan(bo["backoffice.unemployment_notice"], { personId, claimId: changeId }, "shown");
    const stored = s.files.stored.get(notice.file.key);
    s.check("I12", "the state's notice is kept byte for byte", "%PDF-1.4 state notice", stored ? new TextDecoder().decode(stored) : null, opKey("backoffice.unemployment_notice"));
    const { rows } = await s.plan(bo["backoffice.unemployment_claim_list"], { page: {} }, "listed");
    s.check("I12", "claim list shows this claim once", 1, rows.filter((r) => r.id === changeId).length, opKey("backoffice.unemployment_claim_list"));
    const answer = await s.plan(draft, { personId, placement_id: claim.placement_id, received_on: claim.received_on,
      base_period_start: a.from, base_period_end: a.through }, "shown");
    const wages = s.checks.filter((c) => c.worker === worker && c.locked && !c.voided && a.from <= c.payDate && c.payDate <= a.through).reduce((n, c) => n + c.gross, 0n);
    const last = [...s.sheets.values()].filter((x) => x.job === job && x.approved)
      .flatMap((x) => x.days.flatMap((h, i) => O.q(h)[0] ? [O.nextDay(x.end, i - 6)] : [])).sort().at(-1);
    const line = (name: string) => answer.draft.split("\n").find((l) => l.startsWith(name))?.split(/\): |: /).at(-1);
    s.check("I12", "unemployment answer states wages on posted paychecks and the last day worked", [worker, fixed(wages), last],
      [line("Worker"), line("Base-period wages")?.replace(/[$,]/g, ""), line("Last day worked")], opKey(draft.name));
  },
  /** Kanmon is a fake here: this shows what we would ask, not that anyone funds an invoice. */
  async finance(s, a) {
    const finance = bo["backoffice.finance_invoices"], connect = bo["backoffice.kanmon_connect"], bill = must(s.bills.get(a.invoice), "invoice");
    await s.w.seed.workspacePatch({ features: { backoffice: true, kanmon: true } });
    const connected = await s.w.through(connect, settles["backoffice.kanmon_connect"], {}, STEVE);
    const financed = await s.w.through(finance, settles["backoffice.finance_invoices"], { invoiceIds: [bill.id] }, STEVE);
    const sent = s.vertex.sent("POST /api/platform/v2/embedded-session").flatMap((body) =>
      (JSON.parse(body) as { data: { invoices: { platformInvoiceId: string; invoiceAmountCents: number }[] } }).data.invoices);
    s.check("I2", "financing asks for the open balance only (provider mocked)", ["connected", "financed", [[bill.id, Number(O.receivables(bill.amounts).ar)]]],
      [connected.status, financed.status, sent.map((i) => [i.platformInvoiceId, i.invoiceAmountCents])]);
    for (const op of [finance.name, connect.name]) for (const group of ["operations", "settles"]) s.mark(opKey(op, group), "MOCKED (not proven)");
    s.mark(O.capability("backoffice", "lanes", "kanmon"), "MOCKED (not proven)");
  },
  /** The office keeps one worker's pay back, or lets it go. The hours stay approved and everyone else is still paid. */
  async hold(s, a) {
    const op = bo["backoffice.set_paycheck_hold"], target = s.payTarget(a.client, a.end), personId = must(s.people.get(a.worker), a.worker);
    const key = `${a.worker}/${a.end}`, reason = "Confirm the rate", changeId = s.press();
    const show = () => s.plan(bo["backoffice.pay_run"], target);
    const hours = () => s.w.admin`select to_jsonb(h) as row from hours h order by id`;
    const before = await show(), approved = await hours(), held = s.onHold.get(key);
    const check = before.checks.find((c) => c.personId === personId);
    const input = { ...target, changeId, personId, reason, ...(a.release ? { held: false, holdId: must(held, "hold"), employerFein: s.firms.get(s.person(a.worker).employer) }
      : { held: true, ...((offer) => ({ employerFein: offer.employerFein, payDate: offer.payDate }))(must(check?.hold, "hold offer")) }) };
    await s.plan(op, input, "edited", a.mode);
    if (a.release) s.onHold.delete(key); else s.onHold.set(key, changeId);
    const after = await show(), gross = fixed(s.owed(a.client, a.end));
    s.check("I6", `held paychecks after ${a.release ? "a release" : "a hold"}`, a.release ? [] : [[personId, changeId, reason]],
      after.held.flat().filter((h) => h.code === "manual").map((h) => [h.personId, h.manual?.id, h.reason]), opKey(op.name));
    s.check("I6", `the pay run ${a.release ? "takes back" : "leaves out"} only this worker`, { listed: !!a.release, total: gross },
      { listed: after.checks.some((c) => c.personId === personId), total: fixed(O.cents(after.totalUsd ?? "0")) }, opKey(op.name));
    s.check("I6", "a hold changes no approved hours", approved, await hours(), opKey(op.name));
    if (!a.release && before.issue) await s.denied(bo["backoffice.issue_paychecks"], { ...before.issue, changeId: s.press() }, "conflict",
      { label: "a pay run read before the hold cannot pay the held worker", invariant: "I6" });
  },
  /** Prints the client's numbered checks. The paper says what the books say, and printing moves no money. */
  async "print-checks"(s, a) {
    const op = bo["backoffice.print_paychecks"], target = s.payTarget(a.client, a.end);
    const mine = s.checks.filter((c) => c.client === a.client && c.end === a.end && c.number && !c.voided);
    const paper = mine.filter((c) => !c.written).sort((x, y) => Number(x.number) - Number(y.number));
    const offered = (await s.plan(bo["backoffice.pay_run"], target)).printLists.flatMap((list) => list.checks);
    if (!s.check("I5", "checks offered for printing, without any the firm wrote itself", paper.map((c) => [c.id, c.number]),
      offered.map((c) => [c.paycheckId, c.number]), opKey("backoffice.pay_run"))) return;
    const input = { ...target, changeId: s.press(), stock: a.stock, includeMicr: false, checks: offered.map(({ paycheckId, paymentId }) => ({ paycheckId, paymentId })) };
    const print = (asked: object) => s.timed(op.name, () => s.w.through(op, settles["backoffice.print_paychecks"], asked, STEVE));
    const money = () => s.w.admin`select (select jsonb_agg(to_jsonb(p) order by p.id) from payment p) as payments,
      (select jsonb_agg(to_jsonb(c) order by c.id) from paycheck c) as paychecks, (select jsonb_agg(to_jsonb(l) order by l.id) from line l) as lines`;
    const before = await money(), file = await print(input);
    if (!planned(file) || file.status !== "drawn") throw new ProductFault(`${op.name}: ${JSON.stringify(file)}`);
    const { text: pages } = await extractText(await getDocumentProxy(file.file.slice()));
    // Each sheet: the worker, the number, the net pay in figures and words, and gross pay on the stub below it.
    const says = paper.map((c, i) => [c.worker, c.number!, dollars(c.net), must(a.words[i], "amount in words"), dollars(c.gross)]);
    s.check("I5", `printed checks, ${a.stock} of the sheet`, says, pages.map((page, i) => (says[i] ?? []).filter((v) => page.replace(/\s+/g, " ").includes(v))),
      opKey(op.name), opKey(op.name, "settles"), O.capability("backoffice", "lanes", "paychecks"));
    const again = await print(input);
    s.check("I10", "one print request gives out its checks once", { word: "conflict", receipts: 1 }, { word: wordOf(again),
      receipts: await s.w.count`change where id = ${input.changeId}::uuid and op = ${op.name}` }, opKey(op.name));
    const own = mine.find((c) => c.written);
    if (own) {
      const [payment] = await s.w.admin<{ id: string }[]>`select id::text from payment where paycheck_id = ${own.id}::uuid`;
      const refused = await print({ ...input, changeId: s.press(), checks: [{ paycheckId: own.id, paymentId: must(payment, "payment").id }] });
      s.check("I5", "a check the firm wrote itself is never printed a second time", "conflict", wordOf(refused), opKey(op.name));
    }
    s.check("I5", "printing changes no paycheck, line or payment", before, await money(), opKey(op.name));
  },
  report: (s, a) => reports[a.of](s, a),
  async "release-billing"(s, a) {
    const op = ao["ats.release_hours_billing"], sheet = must(s.sheets.get(`${a.job}/${a.end}`), "questioned hours");
    const input = { applicationId: s.card(a.job).id, changeId: s.press(), weekEnding: a.end, revisionId: sheet.revision, note: "Agreed by phone" };
    await s.denied(op, { ...input, note: " " }, "invalid_input");
    await s.plan(op, input, "released", a.mode);
    const [row] = await s.w.admin<{ bill: string; pay: string }[]>`
      select bill_status as bill, pay_status as pay from hours where id = ${sheet.revision}::uuid`;
    s.check("I2", "billing is released without approving pay", ["approved", "pending"], row ? [row.bill, row.pay] : null, opKey(op.name));
    sheet.billable = true;
  },
  async convert(s, a) {
    const card = s.card(a.job), job = s.job(a.job), fee = must(job.convertFee, "conversion fee");
    const { convert } = await s.plan(ao["ats.placement"], { placedApplicationId: card.id });
    if (!s.check("I2", "temp-to-hire offers the agreed fee", fixed(O.cents(fee)), convert?.convert.fee ?? null, opKey("ats.placement"))) return;
    await s.plan(ao["ats.move"], { ...convert, changeId: s.press() }, "moved", a.mode);
    const [ended] = await s.w.admin<{ cause: string | null; until: string | null }[]>`
      select data#>>'{fell_off,cause}' as cause, ends_on::text as until from placement
      where application_id = ${card.id}::uuid and kind = 'contract' order by id desc limit 1`;
    s.check("I2", "conversion ends the assignment today", ["converted", s.today()], ended ? [ended.cause, ended.until] : null, opKey("ats.move"));
    await s.billFee({ client: job.client, as: a.as, mode: a.mode }, card.id, fee, 1);
  },
};
