import { operations as people } from "@drip/people/routes";
import * as backoffice from "@drip/backoffice/routes";
import { overdueInvoices } from "@drip/backoffice/server";
import { planned, query, type Op, type Plan } from "@drip/base/op";
import { STEVE, wordOf } from "@drip/base/testkit/world";
import { z } from "../../../base/node_modules/zod/index.js";
import { effects } from "./effects.ts";
import { pdfWords, stubsMatch } from "./gaps.ts";
import * as O from "./oracle.ts";
import type { Bill, Simulation } from "./sim.test.ts";
import { bo, fixed, MOCK_EMPLOYER_TAX, MOCK_TAX, must, opKey, ProductFault, sorted } from "./support.ts";
import type { Act, PROBES } from "./workload.ts";

type Attack = Extract<Act, { kind: "attack" }>;
type Probe = (s: Simulation, a: Attack) => Promise<void>;
const issue = bo["backoffice.issue_invoice"], invoices = bo["backoffice.invoices"], previewPayment = bo["backoffice.preview_payment"],
  previewCredit = bo["backoffice.preview_invoice_credit"], aging = bo["backoffice.invoice_aging"], statements = bo["backoffice.statements"];

const billed = (s: Simulation, label: string | undefined) => must(s.bills.get(label ?? ""), `invoice ${label}`);
const two = (s: Simulation, a: Attack) => [billed(s, a.invoices?.[0]), billed(s, a.invoices?.[1])] as const;
/** With several legal employers a payment sheet has to be told whose account it is. Every client here has one. */
const firm = (s: Simulation, client: string) => s.workload.employers.length < 2 ? {} :
  { employerId: s.employerIds.get(s.person(must(s.jobsByClient.get(client)?.[0], "client job").worker).employer) };
const openOf = (bill: Bill) => O.receivables(bill.amounts).ar;
const net = (bill: Bill, ...kinds: O.ArMovement["kind"][]) => bill.amounts.reduce((n, m) => kinds.includes(m.kind) ? n + m.amount : n, 0n);
const dollars = (cents: bigint) => `$${fixed(cents).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
/** The one word every screen must agree on. */
function wordFor(bill: Bill) {
  if (openOf(bill) > 0n) return "Open";
  if (net(bill, "writeoff") > 0n) return "Settled";
  return net(bill, "cash", "msp", "apply") >= net(bill, "invoice") ? "Paid" : "Credited";
}
const later = query({
  name: "sim.overdue_invoices", caller: "admin", input: z.strictObject({ rootId: z.string(), today: z.iso.date() }),
  run: async (db, { rootId, today }) => {
    const found = await overdueInvoices(db, { today, take: 50, rootId, scope: "me", memberId: null } as never);
    return { status: "listed" as const, detail: found?.selected?.detail ?? null };
  },
});
const creditPress = (s: Simulation, bill: Bill, amountUsd: string, extra?: object) =>
  ({ changeId: s.press(), companyId: s.clients.get(bill.client), creditInvoiceId: bill.id, reason: "Fixture attack", amountUsd, ...extra });
const paymentPress = (s: Simulation, bill: Bill, amountUsd: string) => ({ changeId: s.press(), invoiceId: bill.id, amountUsd, paidOn: s.today() });

/** What the screens may offer to pay back: credit the client holds beyond everything it still owes. */
const refundable = (s: Simulation, client: string) => {
  const { ar, unapplied } = O.receivables(s.movements.get(client) ?? []);
  return unapplied > ar ? unapplied - ar : 0n;
};
const REFUSED = ["conflict", "invalid_input"];
/** Which press saved something, and that every other one was refused in words. */
const verdicts = (pair: readonly unknown[]) => pair.map((v) => { const word = wordOf(v as never); return REFUSED.includes(word) ? "refused" : word; });
/** Two different presses for the same money. The first holds its lock while the second waits on it. */
async function duel<I, F, P extends Plan, J, G, R extends Plan>(s: Simulation, op: Op<I, F, P>, lead: unknown, rival: unknown, other: Op<J, G, R> | Op<I, F, P> = op) {
  return s.timed(`${op.name}#duel`, async () => {
    const held = s.w.midway(op, "write"), leading = s.w.act(held.op, lead, STEVE);
    try {
      await Promise.race([held.reached, leading.then((v) => { throw new ProductFault(`${op.name}: lead did not reach write (${wordOf(v)})`); })]);
      const second = s.w.act(other as Op<J, G, R>, rival, STEVE);
      // If the rival never waits, the two were not serialized. The books below decide whether that cost anything.
      return await Promise.all([leading, second, s.w.blocked().catch(() => {}).finally(held.go)]).then(([x, y]) => [x, y] as const);
    } catch (error) {
      if (error instanceof ProductFault) throw error;
      throw new ProductFault(`${op.name}: ${String(error)}`);
    } finally { held.go(); }
  });
}
/** An alert drops the cents of a whole-dollar amount. */
const owedIn = (line: string) => { const found = /\$([\d,]+(?:\.\d{2})?) owed/.exec(line)?.[1]; return found ? fixed(O.cents(found.replaceAll(",", ""))) : line; };
const paymentRows = (s: Simulation, id: string) => s.w.admin<{ invoice: string | null; amount: string }[]>`
  select invoice_id::text as invoice, sum(amount)::text as amount from payment where id = ${id}::uuid or parent_id = ${id}::uuid
  group by invoice_id having sum(amount) <> 0 or invoice_id is not null order by invoice_id`;
const rowFor = async (s: Simulation, bill: Bill) => {
  const view = await s.plan(invoices, { show: "issued", invoiceId: bill.id }, "issued");
  return view.status === "issued" ? view.rows.find((r) => r.id === bill.id) : undefined;
};
/** The office's list shows one page at a time. A year of invoices takes more than one. */
async function everyPage(s: Simulation, state: "open" | "paid") {
  const ids: string[] = [];
  for (let before: string | undefined, more = true; more;) {
    const page = await s.plan(invoices, { show: "issued", state, page: { take: 50, ...(before && { before }) } }, "issued");
    if (page.status !== "issued") break;
    ids.push(...page.rows.map((r) => r.id));
    before = page.next ?? undefined;
    more = before !== undefined;
  }
  return ids;
}
async function rooms(s: Simulation, client: string) {
  const { ar, unapplied } = O.receivables(s.movements.get(client) ?? []), companyId = s.clients.get(client);
  for (const mode of ["payment", "refund"] as const) {
    const shown = await s.plan(previewPayment, { companyId, ...firm(s, client), mode, amountUsd: "open" }, "shown");
    s.check("I4", `credit left to apply and to refund agree in a ${mode} preview`, [fixed(ar), fixed(unapplied), fixed(refundable(s, client))],
      [shown.invoiceOwedUsd, shown.unappliedCreditUsd, shown.refundableCreditUsd], opKey(previewPayment.name));
  }
  await s.ar(client, s.today());
}

export const attacks: Record<(typeof PROBES)[number], Probe> = {
  /** Eight places that print the same invoice. A write-off, a credit and a payment must reach every one. */
  async surfaces(s, a) {
    const bill = billed(s, a.invoice), companyId = s.clients.get(bill.client), open = fixed(openOf(bill)), word = wordFor(bill);
    const total = fixed(bill.subtotal + bill.tax);
    const [saved] = await s.w.admin<{ total: string }[]>`select total::text from invoice where id = ${bill.id}::uuid`;
    s.check("I2", "surface: saved invoice total", total, saved && fixed(O.cents(saved.total)));
    const row = await rowFor(s, bill);
    s.check("I4", "surface: issued invoice list", { total, open, word }, row && { total: row.amountUsd, open: row.openUsd, word: row.settled }, opKey(invoices.name));
    for (const state of ["open", "paid"] as const) {
      const listed = await everyPage(s, state);
      s.check("I4", `surface: ${state} invoice filter`, state === "open" ? openOf(bill) > 0n : word === "Paid",
        listed.includes(bill.id));
    }
    const { rows } = await s.plan(aging, { day: s.today() }, "exported");
    s.check("I4", "surface: invoice aging", open, fixed(rows.slice(1).filter((r) => r[0] === bill.client && r[1] === String(row?.number)).reduce((n, r) => n + O.cents(r[7] || "0"), 0n)),
      opKey(aging.name));
    const list = backoffice.links["backoffice.portal_invoices"], link = await s.portal(bill.client, ["invoices", "hours"]);
    const { detail } = await s.plan(list, { invoiceId: bill.id }, "listed", undefined, link);
    s.check("I4", "surface: client portal", { total, word }, detail && { total: detail.totalUsd, word: detail.status }, opKey(list.name, "links"));
    const pdf = bo["backoffice.invoice_pdf"];
    const file = await s.timed(pdf.name, () => s.w.through(pdf, backoffice.settles["backoffice.invoice_pdf"], { invoiceId: bill.id }, STEVE));
    if (!planned(file) || file.status !== "drawn") throw new ProductFault(`${pdf.name}: ${JSON.stringify(file)}`);
    s.check("I2", "surface: PDF prints the total", true, (await pdfWords(file.file)).includes(dollars(bill.subtotal + bill.tax)), opKey(pdf.name));
    const books = O.receivables(s.movements.get(bill.client) ?? []);
    const { eligible } = await s.plan(statements, { changeId: s.press() }, "statements");
    s.check("I4", "surface: statement offered only while money is owed", books.ar - books.unapplied > 0n, eligible.some((e) => e.companyId === companyId),
      opKey(statements.name));
    const alert = await s.w.act(later, { rootId: bill.id, today: O.nextDay(s.today(), 400) }, STEVE);
    const line = planned(alert) ? alert.detail : wordOf(alert);
    s.check("I4", "surface: overdue alert", openOf(bill) > 0n ? open : null, line && owedIn(line));
    const shown = await s.plan(previewPayment, { companyId, ...firm(s, bill.client) }, "shown");
    s.check("I4", "surface: payment sheet", openOf(bill) > 0n ? open : null, shown.invoices.find((r) => r.id === bill.id)?.openUsd ?? null, opKey(previewPayment.name));
    await s.ar(bill.client, bill.end);
  },
  async "correct-refused"(s, a) {
    await s.denied(issue, await correction(s, billed(s, a.invoice)), "conflict", { label: "a paid or credited invoice cannot be corrected" });
  },
  /** New terms: the old invoice is taken back and replaced for the same money, so its hours can still be revised. */
  async correct(s, a) {
    const bill = billed(s, a.invoice), result = await s.plan(issue, await correction(s, bill), "issued", "replay");
    const id = must(result.invoiceId, "replacement invoice");
    s.check("I2", "a correction makes a new invoice", true, id !== bill.id);
    const [all] = await s.w.admin<{ net: string }[]>`select sum(total)::text as net from invoice where company_id = ${s.clients.get(bill.client)!}::uuid`;
    s.check("I3", "the old invoice, its reversal and its replacement add up to one bill", fixed(bill.subtotal + bill.tax), all && fixed(O.cents(all.net)));
    bill.id = id;
    await s.ar(bill.client, bill.end);
  },
  async "credit-refused"(s, a) {
    await s.denied(issue, creditPress(s, billed(s, a.invoice), must(a.amount, "amount")), REFUSED, { label: "credits never pass the invoice total", invariant: "I3" });
  },
  async "pay-refused"(s, a) {
    await s.denied(issue, paymentPress(s, billed(s, a.invoice), must(a.amount, "amount")), REFUSED, { label: "a settled invoice takes no payment", invariant: "I4" });
  },
  async "writeoff-refused"(s, a) {
    await s.denied(issue, { changeId: s.press(), writeOffInvoiceId: billed(s, a.invoice).id, amountUsd: a.amount }, REFUSED,
      { label: "a write-off read before the last payment is refused", invariant: "I4" });
  },
  async "writeoff-race"(s, a) {
    for (const [i, bill] of two(s, a).entries()) {
      const amount = fixed(openOf(bill)), off = { changeId: s.press(), writeOffInvoiceId: bill.id, amountUsd: amount }, paid = paymentPress(s, bill, amount);
      const settled = () => s.w.count`payment where invoice_id = ${bill.id}::uuid and amount = ${amount}::numeric`, before = await settled();
      const words = verdicts(i ? await duel(s, issue, paid, off) : await duel(s, issue, off, paid));
      s.check("I10", `write-off against a payment: ${i ? "payment" : "write-off"} first`, ["issued", "refused"], words, opKey(issue.name));
      const wonOff = words[i ? 1 : 0] === "issued", wonPaid = words[i ? 0 : 1] === "issued";
      if (wonOff) s.settle(bill, bill.client, "writeoff", O.cents(amount), "Bad debt");
      if (wonPaid) s.settle(bill, bill.client, "cash", O.cents(amount), "Cash");
      s.check("I10", "one of the two settled the balance", 1, await settled() - before);
    }
  },
  /** The client's rate, terms and the firm's own name change after the invoice went out. Its seller details are not compared: drip-v2 hides
   * them on purpose when the tax number no longer matches, and whether to keep the old ones is a product choice. */
  async "tax-settings"(s, a) {
    const bill = billed(s, a.invoice), client = must(s.workload.clients.find((c) => c.id === bill.client), "client");
    const list = backoffice.links["backoffice.portal_invoices"];
    const printed = async () => (await s.plan(list, { invoiceId: bill.id }, "listed", undefined, await s.portal(bill.client, ["invoices", "hours"]))).detail;
    const before = must(await printed(), "portal invoice"), op = people["people.edit_company"];
    const edited = await s.w.act(op, { id: s.clients.get(bill.client), changeId: s.press(), seen: { sales_tax_rate: client.tax },
      to: { sales_tax_rate: a.amount } }, STEVE);
    if (!planned(edited)) throw new ProductFault(`${op.name}: ${JSON.stringify(edited)}`);
    const [saved] = await s.w.admin<{ settings: { new_hire_reporting: object } }[]>`select data->'backoffice' as settings from workspace where id = ${s.w.workspaceId}::uuid`;
    const now = must(saved, "workspace settings").settings;
    await s.w.seed.workspacePatch({ backoffice: { ...now, payment_terms_days: 7,
      new_hire_reporting: { ...now.new_hire_reporting, fein: "98-7654321", employer_name: "Renamed Staffing" } } });
    const after = must(await printed(), "portal invoice");
    const money = ({ firmAddress: _address, billingContact: _contact, remit: _remit, ...rest }: typeof after) => rest;
    s.check("I3", "a new tax rate or legal number leaves an issued invoice's money alone", money(before), money(after), opKey(list.name, "links"));
  },
  /** Five invoices from one press share one moment. Pages must still show each exactly once, in the same order. */
  async batch(s, a) {
    const end = must(a.end, "week"), today = s.today(), companies = s.workload.clients;
    const issues = [];
    for (const { id } of companies) {
      const companyId = s.clients.get(id), { seen, total } = await s.plan(bo["backoffice.invoice"], { companyId, weekEnding: end });
      issues.push({ companyId, weekEnding: end, seen });
      const book = s.billing(id, end);
      s.check("I2", "batch invoice preview", fixed(book.total), total && fixed(O.cents(total)));
    }
    await s.plan(issue, { changeId: s.press(), issues }, "issued", "replay");
    for (const { id } of companies) {
      const rows = await s.w.admin<{ id: string }[]>`select id::text from invoice where company_id = ${must(s.clients.get(id), id)}::uuid`;
      s.check("I2", "one invoice for each client in the batch", 1, rows.length);
      const book = s.billing(id, end);
      const part: O.ArMovement = { kind: "invoice", amount: book.total, day: today };
      s.invoiced.set(`${id}/${end}`, book); s.move(id, part);
      s.post(today, "AR", "Revenue", book.subtotal); s.post(today, "AR", "Tax", book.tax);
      s.bills.set(`batch-${id}`, { id: must(rows[0], "batch invoice").id, client: id, end, subtotal: book.subtotal, tax: book.tax, amounts: [part] });
    }
    const walk = async (take: number) => {
      const seen: string[] = [];
      let before: string | null | undefined;
      for (let i = 0; i < 10; i++) {
        const page = await s.plan(invoices, { show: "issued", page: { take, ...(before && { before }) } }, "issued");
        if (page.status !== "issued") break;
        seen.push(...page.rows.map((r) => r.id));
        before = page.next;
        if (!before) break;
      }
      return seen;
    };
    const whole = await walk(50), wanted = sorted(companies.map(({ id }) => billed(s, `batch-${id}`).id));
    s.check("I4", "every invoice of the batch is listed once", wanted, sorted(whole), opKey(invoices.name));
    for (const take of [1, 2, 3]) s.check("I4", `pages of ${take} repeat and skip nothing`, whole, await walk(take));
    for (const { id } of companies) await attacks.surfaces(s, { ...a, invoice: `batch-${id}` });
  },
  async "credit-bad-input"(s, a) {
    const [mine, theirs] = two(s, a);
    const [line] = await s.w.admin<{ id: string }[]>`select id::text from line where invoice_id = ${theirs.id}::uuid and kind <> 'tax' order by id limit 1`;
    const lineId = must(line, "other invoice line").id, refuse = (input: object, word: string, label: string) =>
      s.denied(issue, input, word, { label, invariant: "I3" });
    await refuse(creditPress(s, mine, "10", { lineId }), "conflict", "a line of another invoice cannot be credited");
    await refuse(creditPress(s, mine, "10", { companyId: s.clients.get(theirs.client) }), "conflict", "another client's invoice cannot be credited");
    for (const amount of ["0", "0.00", "-10", "0.001"]) await refuse(creditPress(s, mine, amount), "invalid_input", `a credit of ${amount} is not an amount`);
  },
  async "over-credit"(s, a) {
    const bill = billed(s, a.invoice), total = bill.subtotal + bill.tax;
    const [row] = await s.w.admin<{ credited: string }[]>`select coalesce(sum(-c.total), 0)::text as credited from invoice c
      where c.total < 0 and c.data->>'original_invoice_id' = ${bill.id}`;
    const credited = O.cents(must(row, "credits").credited);
    s.check("I3", "credits never pass 100% of the invoice", fixed(credited < total ? credited : total), fixed(credited), opKey(issue.name));
    await s.ar(bill.client, bill.end);
  },
  async "refund-refused"(s, a) {
    await s.denied(issue, { changeId: s.press(), companyId: s.clients.get(must(a.client, "client")), refund: true, amountUsd: a.amount, paidOn: s.today() },
      REFUSED, { label: "no refund beyond the credit a client has left", invariant: "I4" });
  },
  async "previews-read-only"(s, a) {
    const bill = billed(s, a.invoice), companyId = s.clients.get(bill.client), before = await effects(s.w);
    const credits = [];
    for (let i = 0; i < 2; i++) {
      credits.push((await s.plan(previewCredit, { invoiceId: bill.id }, "shown")).amountUsd);
      for (const mode of ["payment", "apply_credit", "refund"]) await s.plan(previewPayment, { companyId, mode, amountUsd: a.amount }, "shown");
      await s.plan(previewPayment, { companyId, allocations: [{ invoiceId: bill.id, amountUsd: a.amount }], amountUsd: a.amount }, "shown");
    }
    const left = fixed(bill.subtotal - (s.credited.get(`${bill.id}/`)?.principal ?? 0n));
    s.check("I3", "looking at a credit uses up none of it", [left, left], credits, opKey(previewCredit.name));
    s.check("I10", "previews write nothing", before, await effects(s.w), opKey(previewPayment.name));
  },
  async "credit-parity"(s, a) {
    const bill = billed(s, a.invoice), look = async () => O.cents((await s.plan(previewCredit, { invoiceId: bill.id }, "shown")).amountUsd);
    const before = await look();
    s.check("I10", "credit preview offers exactly what is left", fixed(bill.subtotal - (s.credited.get(`${bill.id}/`)?.principal ?? 0n)), fixed(before),
      opKey(previewCredit.name));
    await s.denied(issue, creditPress(s, bill, fixed(before + 1n)), REFUSED, { label: "one cent past the credit preview is refused" });
    await s.money({ kind: "credit", invoice: must(a.invoice, "invoice"), as: `${a.invoice}-parity`, amount: must(a.amount, "amount") });
    if (s.check("I10", "the preview falls by exactly the credit", fixed(before - O.cents(a.amount!)), fixed(await look()))) {
      s.sometimes("preview_vs_commit_parity");
      if (bill.tax && s.creditLines.get(bill.id)!.length > 1) s.sometimes("multi_line_taxed_preview");
    }
  },
  /** One short check, oldest invoice first. What the sheet shows is what the press must save, to the cent. */
  async "payment-parity"(s, a) {
    const client = must(a.client, "client"), labels = must(a.invoices, "invoices"), bills = labels.map((l) => billed(s, l));
    const input = { companyId: s.clients.get(client), invoiceIds: bills.map((b) => b.id), amountUsd: must(a.amount, "amount") };
    let left = O.cents(input.amountUsd);
    const model = bills.map((bill, i) => {
      const open = openOf(bill), amount = left < open ? left : open;
      left -= amount;
      return { invoice: labels[i]!, id: bill.id, amount };
    });
    const shown = await s.plan(previewPayment, input, "shown");
    const previewed = model.map(({ id }) => shown.invoices.find((r) => r.id === id)?.appliedUsd ?? null);
    s.check("I4", "payment sheet splits the check oldest first", model.map((m) => fixed(m.amount)), previewed, opKey(previewPayment.name));
    const result = await s.plan(issue, { ...input, changeId: s.press(), paidOn: s.today() }, "issued", "replay");
    const id = must(result.invoiceId, "payment"), rows = await paymentRows(s, id);
    const same = s.check("I10", "saved payment equals its preview", previewed, model.map((m) => {
      const row = rows.find((r) => r.invoice === m.id);
      return row ? fixed(O.cents(row.amount)) : "0.00";
    }), opKey(issue.name));
    if (same) s.sometimes("preview_vs_commit_parity");
    if (model.filter((m) => m.amount).length === 3) s.sometimes("short_check_across_three_invoices");
    s.bookReceipt(`${labels[0]}-check-${s.step}`, id, client, O.cents(input.amountUsd), model.filter((m) => m.amount).map((m) => ({ invoice: m.invoice, amount: fixed(m.amount) })));
    await s.ar(client, bills[0]!.end);
  },
  async "payment-idempotency"(s, a) {
    const client = must(a.client, "client"), [first, second] = two(s, a), one = openOf(first), other = openOf(second);
    const press = (parts: [Bill, bigint][], total: bigint) => ({ companyId: s.clients.get(client), amountUsd: fixed(total), paidOn: s.today(),
      allocations: parts.map(([bill, amount]) => ({ invoiceId: bill.id, amountUsd: fixed(amount) })) });
    const refuse = (input: object, word: string | string[], label: string) => s.denied(issue, input, word, { label });
    await refuse({ ...press([[first, one], [first, one]], 2n * one), changeId: s.press() }, ["conflict", "invalid_input"], "one invoice named twice cannot be paid past its balance");
    await refuse({ ...press([[first, one / 2n], [first, one / 2n]], one), changeId: s.press() }, ["conflict", "invalid_input"], "one invoice named twice is refused even within its balance");
    const changeId = s.press(), paid = { ...press([[first, one], [second, other]], one + other), changeId };
    const result = await s.plan(issue, paid, "issued", "replay"), id = must(result.invoiceId, "payment");
    s.bookReceipt("replayed", id, client, one + other, [{ invoice: a.invoices![0]!, amount: fixed(one) }, { invoice: a.invoices![1]!, amount: fixed(other) }]);
    await refuse({ ...press([[first, one - 100n], [second, other + 100n]], one + other), changeId }, "invalid_input", "the same change ID with other allocations is refused");
    await refuse({ ...paid, amountUsd: fixed(one + other + 1n) }, "invalid_input", "the same change ID with another amount is refused");
  },
  /** One credit applied to an open invoice twice at once, the balance paid twice at once, then a new credit refunded twice at once. */
  async "credit-race"(s, a) {
    const bill = billed(s, a.invoice), amountUsd = must(a.amount, "amount"), cents = O.cents(amountUsd), companyId = s.clients.get(bill.client), paidOn = s.today();
    const apply = () => ({ changeId: s.press(), companyId, applyCredit: true, amountUsd, paidOn, invoiceIds: [bill.id] });
    const spent = await duel(s, issue, apply(), apply());
    s.check("I10", "one credit is applied once", ["issued", "refused"], verdicts(spent), opKey(issue.name));
    for (const verdict of spent) if (planned(verdict)) { const part: O.ArMovement = { kind: "apply", amount: cents, day: paidOn }; s.move(bill.client, part); bill.amounts.push(part); }
    const left = openOf(bill), twice = await duel(s, issue, paymentPress(s, bill, fixed(left)), paymentPress(s, bill, fixed(left)));
    s.check("I10", "one balance is paid once", ["issued", "refused"], verdicts(twice));
    for (const verdict of twice) if (planned(verdict)) s.settle(bill, bill.client, "cash", left, "Cash");
    await s.money({ kind: "receipt", client: bill.client, as: `${a.invoice}-spare`, amount: amountUsd });
    const refund = () => ({ changeId: s.press(), companyId, refund: true, amountUsd, paidOn }), back = await duel(s, issue, refund(), refund());
    s.check("I10", "one credit is refunded once", ["issued", "refused"], verdicts(back));
    for (const verdict of back) if (planned(verdict)) { s.move(bill.client, { kind: "refund", amount: cents, day: paidOn }); s.post(paidOn, "AR", "Cash", cents); }
    await s.ar(bill.client, bill.end);
  },
  "credit-rooms": (s, a) => rooms(s, must(a.client, "client")),
  async "void-refused"(s, a) {
    const check = must(s.checks.findLast((c) => c.worker === a.worker && c.end === a.end && !c.voided), "paycheck");
    await s.denied(bo["backoffice.void_paycheck"], { ...s.payTarget(must(a.client, "client"), must(a.end, "week")), paycheckId: check.id, changeId: s.press() },
      "conflict", { label: "a paycheck whose money is still out cannot be voided", invariant: "I6" });
  },
  /** Four reports of one quarter must tell one story about a voided paycheck. */
  async "void-parity"(s, a) {
    const [from, through] = [must(a.from, "from"), must(a.through, "through")], [firm] = s.firms.keys(), employer = s.firms.get(firm!);
    const register = bo["backoffice.pay_register"], owed = bo["backoffice.tax_owed"], ledger = bo["backoffice.export_accounting"];
    const { totals } = await s.plan(register, { employer, year: from.slice(0, 4), quarter: O.quarterOf(from).at(-1) });
    const { total } = await s.plan(owed, { employer, fromDay: from, throughDay: through }, "listed");
    const { accounts } = O.journal((await s.plan(ledger, { fromDay: from, throughDay: through })).quickbooks.map(toCsv));
    const held = (name: string) => accounts.get(name) ?? 0n;
    s.check("I12", "voided paycheck: register gross equals wages in the ledger", fixed(held("Wages")), totals.grossUsd, opKey(register.name));
    s.check("I12", "voided paycheck: register net equals net pay in the ledger", fixed(-held("Net pay")), totals.netUsd);
    s.check("I12", "voided paycheck: tax owed equals payroll tax in the ledger (tax mocked)", fixed(-held("Payroll tax")), total.totalUsd, opKey(owed.name));
    const { link } = s.card(must(a.job, "job"));
    await s.w.seed.signedIn(s.card(a.job!).id, link.hash);
    const { stubs } = await s.plan(backoffice.links["backoffice.pay_stubs"], {}, "listed", undefined, link);
    const { worker } = s.job(must(a.job, "job"));
    stubsMatch(s, worker, stubs);
    s.check("I12", "no stub still counts as pay, and one says voided", { gross: "0.00", net: "0.00", voided: 1 }, {
      gross: fixed(stubs.filter((x) => !x.voided).reduce((n, x) => n + O.cents(x.grossUsd), 0n)),
      net: fixed(stubs.filter((x) => !x.voided).reduce((n, x) => n + O.cents(x.netUsd), 0n)), voided: stubs.filter((x) => x.voided).length,
    }, opKey("backoffice.pay_stubs", "links"));
    await s.export({ from, through });
  },
  async "give-back-cancel"(s, a) {
    const op = bo["backoffice.give_back_deduction"], target = s.payTarget(must(a.client, "client"), must(a.end, "week"));
    const check = must(s.checks.findLast((c) => c.worker === a.worker && c.end === a.end && c.locked && !c.voided), "paycheck");
    const offer = async () => (await s.plan(bo["backoffice.pay_run"], target)).paid.find((p) => p.id === check.id)?.giveBacks?.[0];
    const { deductionId, waitingIds } = must(await offer(), "give-back");
    await s.plan(op, { ...target, changeId: s.press(), paycheckId: check.id, deductionId, amountUsd: "0", waitingIds }, "edited", "replay");
    s.givingBack.delete(check.worker);
    s.check("I5", "a cancelled give-back waits for nothing", [], (await offer())?.waitingIds ?? null, opKey(op.name));
  },
  async "opening-twice"(s, a) {
    const { worker } = s.job(must(a.job, "job")), opening = must(s.openings.get(worker), "opening"), fein = s.firms.get(s.person(worker).employer);
    const op = bo["backoffice.import_payroll_opening"], file = { fein, cutoff: opening.day, paidThroughWeekEnding: opening.day, replaces: null, csv: s.openingCsv(worker, opening.gross) };
    const again = await s.timed(op.name, () => s.w.through(op, backoffice.settles["backoffice.import_payroll_opening"], { ...file, changeId: s.press() }, STEVE));
    s.check("I12", "the same opening file is not added twice", false, planned(again), opKey(op.name, "settles"));
  },
  /** Hours went to zero and the worker paid it all back. New hours are owed from zero, not from the first paycheck. */
  async "outside-refund"(s, a) {
    const op = bo["backoffice.resolve_overpayment"], target = s.payTarget(must(a.client, "client"), must(a.end, "week")), personId = s.people.get(must(a.worker, "worker"));
    const owed = O.cents(O.sum(s.pieces(s.person(a.worker!), a.end!).map((p) => p.exact)));
    const look = async () => { const run = await s.plan(bo["backoffice.pay_run"], target); return { run, offer: run.overpayments.find((p) => p.personId === personId) }; };
    const { run, offer } = await look();
    s.check("I5", "hours after a repaid zero week are owed from zero", [false, fixed(owed)],
      [run.checks.some((c) => c.personId === personId), offer?.outsideRefundUsd ?? null], opKey(op.name));
    if (!offer?.sourceVersion) return;
    await s.plan(op, { ...target, personId, employerFein: offer.employerFein, sourceVersion: offer.sourceVersion, choice: "outside", changeId: s.press() }, "edited", "replay");
    s.outsideRepaid(a.worker!, -owed);
    const { offer: next } = await look();
    if (s.check("I5", "nothing more is owed either way once it is paid out", [null, "0.00"], [next?.outsideRefundUsd ?? null, next?.remainingUsd ?? "0.00"]))
      s.sometimes("hours_zero_baseline_and_re_revision");
  },
  async "apply-credit"(s, a) {
    const bill = billed(s, a.invoice), amountUsd = must(a.amount, "amount");
    await s.plan(issue, { changeId: s.press(), companyId: s.clients.get(bill.client), applyCredit: true, amountUsd, paidOn: s.today(), invoiceIds: [bill.id] }, "issued", "replay");
    const part: O.ArMovement = { kind: "apply", amount: O.cents(amountUsd), day: s.today() };
    s.move(bill.client, part); bill.amounts.push(part);
    await rooms(s, bill.client);
  },
  /** A remittance that does not add up, or pays an invoice past what is open on it, saves nothing. */
  async "pay-mismatch"(s, a) {
    const bill = billed(s, a.invoice), open = openOf(bill), companyId = s.clients.get(bill.client);
    const press = (received: bigint, given: bigint) => ({ changeId: s.press(), companyId, amountUsd: fixed(received), paidOn: s.today(), allocations: [{ invoiceId: bill.id, amountUsd: fixed(given) }] });
    await s.denied(issue, press(open - 1n, open), REFUSED, { label: "allocations above the check are refused", invariant: "I4" });
    await s.denied(issue, press(open + 1n, open + 1n), REFUSED, { label: "an allocation above the open balance is refused", invariant: "I4" });
  },
  /** One change ID: the same press again changes nothing, and another amount under it is refused. */
  async "change-id"(s, a) {
    const bill = billed(s, a.invoice), amountUsd = must(a.amount, "amount"), paid = paymentPress(s, bill, amountUsd), before = s.findings.length;
    const { invoiceId } = await s.plan(issue, paid, "issued", "replay");
    s.bookReceipt(`${a.invoice}-once-${s.step}`, must(invoiceId, "payment"), bill.client, O.cents(amountUsd), [{ invoice: a.invoice!, amount: amountUsd }]);
    await s.denied(issue, { ...paid, amountUsd: fixed(O.cents(amountUsd) + 1n) }, REFUSED, { label: "the same change ID with another amount is refused" });
    await s.ar(bill.client, bill.end);
    if (s.findings.length === before) s.sometimes("idempotency_replay_and_conflict");
  },
  /** One person locks a paycheck while another discards it. Exactly one of them gets their way. */
  async "lock-race"(s, a) {
    const target = s.payTarget(must(a.client, "client"), must(a.end, "week")), lock = bo["backoffice.lock_paychecks"], discard = bo["backoffice.discard_paycheck"];
    const check = must(s.checks.findLast((c) => c.worker === a.worker && c.end === a.end && !c.locked && !c.voided), "draft paycheck");
    const offer = must((await s.plan(bo["backoffice.pay_run"], target)).lockOffers.find((o) => o.paycheckIds.includes(check.id)), "lock offer");
    const locking = { ...target, changeId: s.press(), paycheckIds: offer.paycheckIds, seen: offer.seen, paper: true }, dropping = { ...target, changeId: s.press(), paycheckId: check.id };
    const first = s.step % 2 === 0, pair = first ? await duel(s, lock, locking, dropping, discard) : await duel(s, discard, dropping, locking, lock);
    const [locked, dropped] = (first ? pair : [pair[1], pair[0]]).map((v) => planned(v as never));
    s.check("I10", "a paycheck is locked or discarded, never both", 1, Number(locked) + Number(dropped), opKey(lock.name));
    const [saved] = await s.w.admin<{ state: string }[]>`select case when status = 'discarded' then status when data->>'locked_at' is not null then 'locked' end as state
      from paycheck where id = ${check.id}::uuid`;
    s.check("I10", "the paycheck says what the winner did", locked ? "locked" : "discarded", saved?.state);
    if (locked) { s.payrollPosting(check, s.today(), 1n); check.locked = true; check.opening = s.openings.get(check.worker); }
    else {
      check.voided = true;
      const decision = s.recoveries.get(check.worker);
      if (decision) decision.balance += check.recovery;
    }
    s.sometimes("lock_against_discard_race");
  },
  /** Close a client's account: spare credit goes to its open invoices, one last check pays the rest, and what is left goes back. */
  async "settle-account"(s, a) {
    const client = must(a.client, "client"), companyId = s.clients.get(client), paidOn = s.today(), employerId = s.employerIds.get(s.person(s.jobsByClient.get(client)![0]!.worker).employer);
    const state = () => O.receivables(s.movements.get(client) ?? []);
    const press = async (mode: "payment" | "apply_credit", amount: bigint, input: object) => {
      const { invoices: open } = await s.plan(previewPayment, { companyId, ...firm(s, client), mode, amountUsd: fixed(amount) }, "shown");
      await s.plan(issue, { changeId: s.press(), companyId, amountUsd: fixed(amount), paidOn, invoiceIds: open.map((r) => r.id), ...input }, "issued", "replay");
    };
    const { ar, unapplied } = state(), use = ar < unapplied ? ar : unapplied;
    if (use > 0n) { await press("apply_credit", use, { applyCredit: true }); s.move(client, { kind: "apply", amount: use, day: paidOn }); }
    const left = state();
    if (left.ar > 0n) { await press("payment", left.ar, {}); s.settle(undefined, client, "cash", left.ar, "Cash"); }
    if (left.unapplied > 0n) {
      await s.plan(issue, { changeId: s.press(), companyId, employerId, refund: true, amountUsd: fixed(left.unapplied), paidOn }, "issued", "replay");
      s.move(client, { kind: "refund", amount: left.unapplied, day: paidOn }); s.post(paidOn, "AR", "Cash", left.unapplied);
      s.sometimes("refund_of_unused_credit");
    }
    await s.ar(client, paidOn);
  },
  /** What we sent the tax provider, against the wages we declared. The provider's answer is mocked. */
  async "wage-base"(s, a) {
    const check = must(s.checks.findLast((c) => c.worker === a.worker && c.end === a.end && !c.voided), "paycheck");
    const sent = s.vertex.sent("POST /payroll/v2/paychecks-batch").flatMap((body) => (JSON.parse(body) as { paychecks: {
      employee: { employeeId: string }; workLocations: { compensations: { amount: number }[] }[] }[] }).paychecks);
    const wages = sent.map((p) => fixed(O.cents(O.sum(p.workLocations.flatMap((l) => l.compensations).map((c) => O.q(c.amount.toFixed(6)))))));
    s.check("I5", "taxable wages sent leave out reimbursements and employer costs (tax mocked)", [fixed(check.gross - check.reimburse)], wages);
    const [saved] = await s.w.admin<{ gross: string; net: string; oncost: string }[]>`select gross::text, net::text,
      (select coalesce(sum(amount), 0)::text from line where paycheck_id = paycheck.id and kind = 'oncost') as oncost from paycheck where id = ${check.id}::uuid`;
    s.check("I5", "employer tax sits beside gross and net, not inside them", [check.gross, check.net, MOCK_EMPLOYER_TAX].map(fixed),
      saved && [saved.gross, saved.net, saved.oncost].map((v) => fixed(O.cents(v))));
  },
  /** Clients who bought exactly the same week at the same rates must be quoted the same amount. */
  async "same-bill"(s, a) {
    const totals: Record<string, string | null> = {};
    for (const [client, companyId] of s.clients) {
      const { total } = await s.plan(bo["backoffice.invoice"], { companyId, weekEnding: must(a.end, "end") });
      totals[client] = total && fixed(O.cents(total));
    }
    // Two jobs on one Saturday, no clock times: nothing in the hours says which came last, so the price must not differ by client.
    s.check("I2", "the same week costs every client the same", [totals["client-1"]], [...new Set(Object.values(totals))].sort(), opKey(bo["backoffice.invoice"].name));
  },
  /** Each legal employer's own entries, by the name at the end of every memo. */
  async "gl-employers"(s, a) {
    const op = bo["backoffice.export_accounting"], day = { fromDay: must(a.from, "from"), throughDay: must(a.through, "through") };
    const { entries } = await s.plan(op, day), names = s.workload.employers.map((e) => e.name);
    const of = (memo: string) => names.find((name) => memo.endsWith(`(${name})`)) ?? "nobody";
    const got = new Map<string, bigint>();
    for (const { memo, postings } of entries) for (const p of postings) {
      const key = `${of(memo)}: ${p.account}`;
      got.set(key, (got.get(key) ?? 0n) + O.cents(p.debitUsd ?? "0") - O.cents(p.creditUsd ?? "0"));
    }
    const want = new Map<string, bigint>(), add = (name: string, account: string, cents: bigint) => {
      if (cents) want.set(`${name}: ${account}`, (want.get(`${name}: ${account}`) ?? 0n) + cents);
    };
    for (const { id, name } of s.workload.employers) {
      const mine = (worker: string) => s.person(worker).employer === id;
      for (const key of s.invoiced.keys()) {
        const [client, end] = key.split("/") as [string, string], { subtotal, tax, total } = s.billing(client, end, id);
        add(name, "AR", total); add(name, "Revenue", -subtotal); add(name, "Tax", -tax);
      }
      for (const c of s.checks.filter((c) => c.locked && !c.voided && mine(c.worker))) {
        add(name, "Wages", c.gross - c.reimburse); add(name, "Reimbursements", c.reimburse); add(name, "Employer tax", MOCK_EMPLOYER_TAX);
        add(name, "Payroll tax", -(MOCK_TAX + MOCK_EMPLOYER_TAX)); add(name, "Deductions", -c.withheld); add(name, "Net pay", -c.net);
      }
    }
    const shown = (map: Map<string, bigint>) => [...map].filter(([, v]) => v).map(([k, v]) => `${k} ${fixed(v)}`).sort();
    s.check("I8", "each legal employer keeps its own ledger", shown(want), shown(got), opKey(op.name));
  },
};

const toCsv = (rows: readonly (readonly (string | null)[])[]) =>
  rows.map((row) => row.map((v) => `"${(v ?? "").replaceAll('"', '""')}"`).join(",")).join("\n");
/** The invoice as saved, with its due date and terms moved fifteen days. */
async function correction(s: Simulation, bill: Bill) {
  const [saved] = await s.w.admin<{ due: string; terms: number | null; address: string | null; orders: Record<string, string | null> | null }[]>`
    select to_char(due_on, 'YYYY-MM-DD') as due, (data->>'payment_terms_days')::int as terms, data->>'billing_address' as address,
      data->'purchase_orders' as orders from invoice where id = ${bill.id}::uuid`;
  const { due, terms, address, orders } = must(saved, "invoice to correct"), po = Object.values(orders ?? {})[0] ?? null;
  return { changeId: s.press(), companyId: s.clients.get(bill.client), correctInvoiceId: bill.id, fromPurchaseOrder: po, purchaseOrder: po,
    dueOn: O.nextDay(due, 15), paymentTermsDays: (terms ?? 30) + 15, billingAddress: address };
}
