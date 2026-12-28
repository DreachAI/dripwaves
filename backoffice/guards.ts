import { planned, type LinkOp, type Op, type Plan } from "@drip/base/op";
import { set as setSetting } from "@drip/platform/server";
import { ANA_AT_MEDLAR, CAST, MEDLAR, STEVE, STEVE_KEY, TIM, VICTOR, wordOf, type World } from "@drip/base/testkit/world";
import { digest } from "@drip/base/contract";
import * as backoffice from "@drip/backoffice/routes";
import * as fixtures from "../../../backoffice/test/world.ts";
import { effects } from "./effects.ts";
import type { Gap } from "./gaps.ts";
import * as O from "./oracle.ts";
import type { Link, Simulation } from "./sim.test.ts";
import { ao, bo, fixed, must, opKey, ProductFault } from "./support.ts";
import type { Act, GUARDED } from "./workload.ts";

type Who = Parameters<World["act"]>[2];
type AnyOp = Op<unknown, unknown, Plan>;
type Guarded = (typeof GUARDED)[number];
type Target = Extract<Act, { kind: "refuse-roles" | "refuse-workspace" }>;

const operation = (name: Guarded) => bo[name.replace(/#.*/, "") as keyof typeof bo] as unknown as AnyOp;

/** A press the firm's own admin could make right now, built from what the product offers them at this moment. */
async function live(s: Simulation, a: Target, name: Guarded): Promise<unknown> {
  const target = s.payTarget(a.client, a.end), changeId = s.press(), personId = must(s.people.get(a.worker), a.worker);
  const run = await s.plan(bo["backoffice.pay_run"], target);
  const offer = <T>(value: T | null | undefined) => must(value, `live offer for ${name}`);
  const check = () => offer(s.checks.findLast((c) => c.worker === a.worker && c.end === a.end && !c.voided));
  const fein = s.firms.get(s.person(a.worker).employer) ?? null, runId = s.achIds.get(`${a.client}/${a.end}`);
  switch (name) {
    case "backoffice.issue_paychecks": return { ...offer(run.issue), changeId };
    case "backoffice.lock_paychecks": {
      const { paycheckIds, seen } = offer(run.lockOffers[0]);
      return { ...target, changeId, paycheckIds, seen };
    }
    case "backoffice.void_paycheck": case "backoffice.discard_paycheck": return { ...target, changeId, paycheckId: check().id };
    case "backoffice.mark_paycheck_paid_by_check": return { ...target, changeId, paycheckIds: [check().id], checkNumber: "900" };
    case "backoffice.download_ach": return { runId: offer(runId) };
    case "backoffice.mark_ach_sent": return { runId: offer(runId), changeId };
    case "backoffice.reverse_payment": {
      const entry = offer(run.register.achFiles.find((f) => f.runId === runId)?.entries?.[0]);
      return { kind: "returned", runId, workerId: entry.workerId, returnedOn: s.today(), reason: "R01 fixture NSF", changeId };
    }
    case "backoffice.issue_invoice": {
      const { seen } = await s.plan(bo["backoffice.invoice"], target);
      return { ...target, seen, changeId };
    }
    case "backoffice.issue_invoice#receipt": case "backoffice.issue_invoice#writeoff": {
      const invoiceId = offer(s.bills.get(a.invoice ?? "")).id;
      return name.endsWith("receipt") ? { changeId, invoiceId, amountUsd: "10.00", paidOn: s.today() }
        : { changeId, writeOffInvoiceId: invoiceId, amountUsd: "10.00" };
    }
    case "backoffice.give_back_deduction": {
      const gives = offer(run.paid.find((p) => p.id === check().id)?.giveBacks[0]);
      return { ...target, changeId, paycheckId: check().id, deductionId: gives.deductionId, amountUsd: "10.00", waitingIds: gives.waitingIds };
    }
    case "backoffice.resolve_overpayment": {
      const over = offer(run.overpayments.find((p) => p.personId === personId));
      return { ...target, changeId, personId, employerFein: over.employerFein, sourceVersion: offer(over.sourceVersion), choice: "waive" };
    }
    case "backoffice.edit_payroll": return { changeId, personId, fein, payroll: { is_1099: false, home_address: fixtures.WORKER_PAY.home_address,
      legal_last_name: "Changed", w4: null }, taxId: null, bankAccount: { routing: "021000021", account: "9999999", type: "checking" }, bankSplit: null };
    case "backoffice.adjust_sick_balance": return { personId, fein, changeId, effective_on: s.today(), hours: "8", reason: "Fixture correction" };
    case "backoffice.pay_run": return target;
    case "backoffice.pay_register": return { employer: fein, year: a.end.slice(0, 4), quarter: null };
    case "backoffice.sick_leave": case "backoffice.unemployment_claims": return { personId };
    case "backoffice.tax_owed": return { employer: fein, fromDay: O.nextDay(a.end, -30), throughDay: O.nextDay(a.end, 30) };
    case "backoffice.download_accounting": case "backoffice.sales_tax": return { fromDay: O.nextDay(a.end, -30), throughDay: s.today() };
    case "backoffice.hours": return { personId };
    case "backoffice.invoice_pdf": return { invoiceId: offer(s.bills.get(a.invoice ?? "")).id };
    case "backoffice.preview_invoice_credit": return { invoiceId: offer(s.bills.get(a.invoice ?? "")).id };
  }
}

/** What only the first workspace may see: its record ids and its paycheck and invoice money. */
function secrets(s: Simulation) {
  const money = [...s.checks.flatMap((c) => [c.gross, c.net]), ...[...s.bills.values()].map((b) => b.subtotal + b.tax)].filter((n) => n !== 0n).map(fixed);
  return new Set([...s.people.values(), ...s.clients.values(), ...s.checks.map((c) => c.id), ...s.achIds.values(),
    ...[...s.bills.values()].map((b) => b.id), ...[...s.cards.values()].flatMap((c) => [c.id, c.jobId]), ...money]);
}

/** Nothing written, and nothing of the first workspace shown beyond what the caller typed in. A read may answer with its own empty page. */
async function sealed(s: Simulation, name: string, label: string, input: unknown, press: () => Promise<unknown>, write: boolean, group = "operations") {
  const before = await effects(s.w), typed = JSON.stringify(input);
  let word: string, shown = "";
  try {
    const result = await s.timed(name, press) as Parameters<typeof wordOf>[0];
    word = planned(result) ? "answered" : "refused";
    shown = JSON.stringify(result);
  } catch (error) { word = `crashed: ${String(error)}`; }
  const leaked = [...secrets(s)].filter((v) => shown.includes(v) && !typed.includes(v));
  const unchanged = JSON.stringify(before) === JSON.stringify(await effects(s.w));
  const want = write || word !== "answered" ? "refused" : "answered";
  const ok = s.check("I14", `${name}: ${label}`, { word: want, leaked: [], unchanged: true }, { word, leaked, unchanged });
  s.mark(opKey(name, group), ok ? "EXPECTED_REFUSAL" : "FAIL");
}

const READS: readonly Guarded[] = ["backoffice.pay_run", "backoffice.pay_register", "backoffice.sick_leave", "backoffice.unemployment_claims",
  "backoffice.tax_owed", "backoffice.download_accounting", "backoffice.sales_tax", "backoffice.hours", "backoffice.invoice_pdf",
  "backoffice.preview_invoice_credit"];

/** An admin of the second workspace, signed in there with back office on. */
async function neighbour(s: Simulation): Promise<{ handle: string; workspaceId: string }> {
  const who = { handle: ANA_AT_MEDLAR, workspaceId: MEDLAR };
  await s.w.admin`update account set data = data || '{"role": "admin"}'::jsonb where handle = ${ANA_AT_MEDLAR}`;
  const [ours] = await s.w.admin<{ data: Record<string, never> }[]>`select data from workspace where id = ${s.w.workspaceId}::uuid`;
  await s.w.seed.workspacePatch(must(ours, "workspace").data, MEDLAR);
  return who;
}

export const guards = {
  async "refuse-roles"(s, a) {
    // drip-v2 has two roles, admin and member. A recruiter, viewer or manager is a member, whatever the firm calls them.
    const role = (name: string) => s.w.admin`update account set data = data || ${s.w.admin.json({ role: name })}::jsonb where handle = ${TIM}`;
    for (const name of a.ops) {
      const op = operation(name), input = await live(s, a, name);
      const write = !READS.includes(name), firm = op.caller === "firm_admin_in_person";
      const callers: [string, Who, readonly string[]][] = [
        ["member", TIM, ["not_admin", "firm_admin_required", "read_only", "admin_in_person"]],
        // An admin's own key and AI worker may read a client invoice. They may not move money or read anyone's pay.
        ...(name === "backoffice.invoice_pdf" ? [] : [["admin's API key", STEVE_KEY, ["admin_in_person"]],
          ["admin's AI worker", { handle: STEVE, agent: s.press() }, ["admin_in_person"]]] as [string, Who, string[]][]),
        ...(write && firm ? [["Dreach support staff", { handle: VICTOR, workspaceId: s.w.workspaceId }, ["firm_admin_required"]] as [string, Who, string[]]] : []),
      ];
      for (const [who, caller, words] of callers)
        await s.denied(op, input, words, { who: caller, label: `${who} is refused`, invariant: "I14" });
      for (const title of ["recruiter", "viewer", "manager"]) {
        await role(title);
        await s.denied(op, input, ["not_admin", "firm_admin_required", "read_only", "error"],
          { who: TIM, label: `an account saved with the unknown role ${title} is refused`, invariant: "I14" });
      }
      await role("member");
    }
  },
  async "refuse-workspace"(s, a) {
    const who = await neighbour(s);
    const own = await s.w.act(bo["backoffice.pay_run"], { companyId: CAST.THEIRS.COMPANY, weekEnding: a.end }, who);
    if (!planned(own)) throw new ProductFault(`second workspace cannot open its own payroll: ${wordOf(own)}`);
    for (const name of a.ops) {
      const op = operation(name), input = await live(s, a, name);
      const settle = backoffice.settles[op.name as keyof typeof backoffice.settles] as never;
      await sealed(s, op.name, `another workspace's admin (${name.split("#")[1] ?? "direct"})`, input,
        () => settle ? s.w.through(op as never, settle, input, who) : s.w.act(op, input, who), !READS.includes(name));
    }
  },
  /** Client, worker and foreign links each open only their own papers. */
  async "refuse-links"(s, a) {
    const who = await neighbour(s), bill = must(s.bills.get(a.invoice), "invoice"), mine = await s.portal(bill.client, ["invoices"]);
    const other = await s.portal(a.other, ["invoices"]);
    const contactId = await s.w.seed.person({ workspaceId: MEDLAR, companyId: CAST.THEIRS.COMPANY, kind: "contact", name: "Their approver" });
    const shared = await s.w.act(ao["ats.share_portal"], { id: s.press(), contactId, sees: ["invoices"] }, who);
    if (!planned(shared)) throw new ProductFault(`ats.share_portal: ${wordOf(shared)}`);
    const theirs = { id: contactId, hash: digest(must(shared.url, "portal URL").split(".").at(-1) ?? ""), workspaceId: MEDLAR };
    const list = backoffice.links["backoffice.portal_invoices"], pdf = backoffice.links["backoffice.portal_invoice_pdf"];
    const stubs = backoffice.links["backoffice.pay_stubs"], w4 = backoffice.links["backoffice.worker_w4"], pay = backoffice.links["backoffice.worker_payroll"];
    if (!planned(await s.w.link(list, { invoiceId: bill.id }, mine))) throw new ProductFault("the client's own link does not open its invoice");
    if (!planned(await s.w.link(list, {}, theirs))) throw new ProductFault("the second workspace's own client link is dead");
    const guest = (op: LinkOp<never, never, Plan>, label: string, input: object, link: Link, write: boolean) =>
      sealed(s, op.name, label, { ...input, ...link }, () => s.w.link(op, input as never, link), write, "links");
    const invoice = { invoiceId: bill.id };
    for (const [label, link] of [["another client's link", other], ["another workspace's client link", theirs],
      ["this link presented in another workspace", { ...mine, workspaceId: MEDLAR }], ["a guessed link", { ...mine, hash: "0".repeat(64) }]] as const) {
      await guest(pdf as never, label, invoice, link, true);
      await guest(list as never, label, invoice, link, false);
    }
    const card = s.card(a.job), stranger = s.card(a.stranger);
    for (const c of [card, stranger]) await s.w.seed.signedIn(c.id, c.link.hash);
    if (!planned(await s.w.link(stubs, { page: { take: 10 } }, card.link))) throw new ProductFault("the worker's own link does not open their stubs");
    for (const [label, link] of [["the worker's link in another workspace", { ...card.link, workspaceId: MEDLAR }],
      ["a guessed worker link", { ...card.link, hash: "0".repeat(64) }]] as const) {
      await guest(stubs as never, label, { page: { take: 10 } }, link, true);
      await guest(pay as never, label, {}, link, true);
      await guest(w4 as never, label, { action: "request", id: s.press() }, link, true);
    }
    // Another worker's link is real: it opens, and shows that worker's papers only.
    const seen = await s.w.link(stubs, { page: { take: 10 } }, stranger.link);
    const own = new Set((s.checksByWorker.get(s.job(a.stranger).worker) ?? []).map((c) => c.id));
    s.check("I14", "another worker's link shows only their own stubs", [true, []],
      [planned(seen), planned(seen) ? seen.stubs.filter((x) => !own.has(x.id)).map((x) => x.id) : null], opKey(stubs.name, "links"));
  },
  /** One impossible press, made with otherwise good values. The books must not move. */
  async "refuse-state"(s, a) {
    const changeId = s.press(), paidOn = s.today(), any = ["conflict", "invalid_input", "not_yours", "not_found", "invoice_unknown", "payment_unknown", "hours_unknown", "card_unknown", "paycheck_unknown"];
    const money = bo["backoffice.issue_invoice"];
    const check = () => must(s.checks.findLast((c) => c.worker === a.worker && c.end === a.end), "paycheck");
    const target = () => s.payTarget(must(a.client, "client"), must(a.end, "week")), bill = () => must(s.bills.get(a.invoice ?? ""), "invoice");
    const zero = "0".repeat(64);
    const [op, input, label] = await (async (): Promise<[unknown, object, string]> => {
      switch (a.what) {
        case "void-again": return [bo["backoffice.void_paycheck"], { ...target(), changeId, paycheckId: check().id }, "a voided paycheck cannot be voided again"];
        case "discard-locked": return [bo["backoffice.discard_paycheck"], { ...target(), changeId, paycheckId: check().id }, "a locked paycheck cannot be discarded"];
        case "lock-again": return [bo["backoffice.lock_paychecks"], { ...target(), changeId, paycheckIds: [check().id], seen: zero, paper: true }, "a voided paycheck cannot be locked"];
        case "paid-again": return [bo["backoffice.mark_paycheck_paid_by_check"], { ...target(), changeId, paycheckIds: [check().id], checkNumber: "999" }, "a paid paycheck cannot be paid again"];
        case "issue-stale": {
          const { issue } = await s.plan(bo["backoffice.pay_run"], target());
          return [bo["backoffice.issue_paychecks"], { ...must(issue, "issue offer"), changeId, seen: zero }, "a stale pay run cannot be issued"];
        }
        case "lock-stale": {
          const { lockOffers: [offer] } = await s.plan(bo["backoffice.pay_run"], target());
          return [bo["backoffice.lock_paychecks"], { ...target(), changeId, paycheckIds: must(offer, "lock offer").paycheckIds, seen: zero }, "stale bank details cannot be locked"];
        }
        case "unrecorded-hours": return [ao["ats.approve_hours"], { weekEnding: a.end, changeId, approvals: [{ applicationId: s.card(a.job!).id, revisionId: s.press() }] },
          "hours nobody recorded cannot be approved"];
        case "receipt-again": return [money, { paymentId: must(s.receipts.get(a.receipt ?? ""), "receipt").id, paidOn, reason: "Again", changeId }, "a returned payment cannot be returned again"];
        case "refund-too-much": {
          const { unapplied } = O.receivables(s.movements.get(must(a.client, "client")) ?? []);
          return [money, { companyId: s.clients.get(a.client!), paidOn, amountUsd: fixed(unapplied + 1n), refund: true, changeId }, "a refund cannot exceed the client's credit by a cent"];
        }
        case "credit-too-much": {
          const { subtotal } = must(s.invoiced.get(`${bill().client}/${bill().end}`), "invoice model");
          return [money, { companyId: s.clients.get(bill().client), creditInvoiceId: bill().id, reason: "Too much", amountUsd: fixed(subtotal + 1n), changeId }, "a credit cannot exceed what is left on the invoice by a cent"];
        }
        case "writeoff-too-much": return [money, { writeOffInvoiceId: bill().id, amountUsd: fixed(O.receivables(bill().amounts).ar + 1n), changeId }, "a write-off cannot exceed the open balance by a cent"];
        case "vendor-again": {
          const { rows } = await s.plan(bo["backoffice.vendor_bills"], {});
          const billIds = rows.filter((r) => r.companyId === s.clients.get(a.client!) && r.weekEnding === a.end).map((r) => r.id);
          s.vendorPaid = billIds.length ? billIds : s.vendorPaid;
          return [bo["backoffice.pay_vendor_bills"], { companyId: s.clients.get(a.client!), billIds: s.vendorPaid, paidOn, reference: "Again", changeId }, "a paid vendor bill cannot be paid again"];
        }
      }
    })();
    await s.denied(op as AnyOp, input, any, { label });
  },
  /** One pay schedule covers the whole workspace, weekly or every two weeks. Semi-monthly is not a choice. */
  async "refuse-frequency"(s, a) {
    const ask = (frequency: string) => ({ id: s.press(), accountId: null, key: "backoffice.payroll_schedule", value: { frequency, anchor: a.anchor }, seen: null });
    const before = await effects(s.w);
    let word: string;
    try { word = planned(await s.w.act(setSetting, ask("semimonthly"), STEVE)) ? "saved" : "refused"; } catch { word = "refused"; }
    s.check("I12", "semi-monthly pay is not offered and changes nothing", ["refused", true],
      [word, JSON.stringify(before) === JSON.stringify(await effects(s.w))]);
  },
} satisfies { [K in "refuse-roles" | "refuse-workspace" | "refuse-links" | "refuse-state" | "refuse-frequency"]: Gap<K> };
