// Use the fixture checkout's pinned schema library; wiring itself does not declare zod.
import { z } from "../../../base/node_modules/zod/index.js";
import { dangerRoom } from "./swarm.ts";

const key = z.string().regex(/^[a-z0-9-]+$/);
const nonnegative = z.string().regex(/^\d+(?:\.\d{1,6})?$/);
const signed = z.string().regex(/^-?\d+(?:\.\d{1,6})?$/);
const day = z.iso.date();
const at = z.iso.datetime({ offset: true });
const state = z.enum(["PA", "TX", "OH", "CA", "CO", "AK", "NV", "KY", "NY", "OR", "WA"]);
const employer = z.strictObject({ id: key, name: z.string(), fein: z.string().optional() });
const client = z.strictObject({
  id: key, tax: nonnegative.optional(), paServiceFee: z.boolean().optional(),
  vendorTerms: z.number().int().min(0).max(365).optional(), fixedVendorTerms: z.literal(true).optional(),
  split: z.literal(true).optional(),
});
const worker = z.strictObject({
  id: key, employer: key, contractor: z.boolean().optional(),
  deduction: z.strictObject({ installment: nonnegative, cap: nonnegative.optional(), annual: nonnegative.optional() }).optional(),
  bank: z.strictObject({ account: z.string().regex(/^\d{4,17}$/), split: nonnegative.optional(),
    /** Another bank, once a worker corrects their account. */
    routing: z.string().regex(/^\d{9}$/).optional(),
    /** The bank has not tested this account yet. */
    untested: z.literal(true).optional() }).optional(),
  /** Track this worker's sick leave bank. `opening` is what the previous payroll provider left them. */
  sick: z.strictObject({ place: z.enum(["CA", "NY"]), opening: nonnegative }).optional(),
});
const job = z.strictObject({
  id: key, client: key, worker: key, state, pay: nonnegative, bill: nonnegative,
  unit: z.enum(["hour", "day", "week"]).optional(),
  shiftPay: nonnegative.optional(), shiftBill: nonnegative.optional(), vendor: key.optional(),
  certified: z.boolean().optional(), exempt: z.literal(true).optional(), allowance: nonnegative.optional(),
  /** Not placed at setup. A "start" act places this worker later, perhaps for days already worked. */
  starts: z.literal("later").optional(),
  /** Temp-to-hire: the fee the client owes when it hires the worker. */
  convertFee: nonnegative.optional(),
  /** New York work outside New York City and Westchester, which have their own sick leave laws. */
  upstate: z.literal(true).optional(),
});
const leave = z.strictObject({ date: day, hours: nonnegative, origin: z.enum(["sick", "prenatal"]) });
/** What a report needs beside its name is checked where it is read. */
const REPORTS = ["unbilled", "payroll-clients", "hours", "po-usage", "sales-tax", "tax-owed", "credit-room", "payment-preview",
  "refund-room", "invoice-pdf", "portal-invoices", "draft-invoice", "download-accounting", "stubs", "w4-copy", "ai-review"] as const;
/** Everything a wrong caller is made to press. A mark after # tells two uses of one press apart. */
export const GUARDED = ["backoffice.issue_paychecks", "backoffice.lock_paychecks", "backoffice.void_paycheck", "backoffice.discard_paycheck",
  "backoffice.mark_paycheck_paid_by_check", "backoffice.download_ach", "backoffice.mark_ach_sent", "backoffice.reverse_payment",
  "backoffice.issue_invoice", "backoffice.issue_invoice#receipt", "backoffice.issue_invoice#writeoff", "backoffice.give_back_deduction",
  "backoffice.resolve_overpayment", "backoffice.edit_payroll", "backoffice.adjust_sick_balance", "backoffice.pay_run", "backoffice.pay_register",
  "backoffice.sick_leave", "backoffice.unemployment_claims", "backoffice.tax_owed", "backoffice.download_accounting", "backoffice.sales_tax",
  "backoffice.hours", "backoffice.invoice_pdf", "backoffice.preview_invoice_credit", "backoffice.invoices", "backoffice.vendor_bills",
  "backoffice.export_accounting", "backoffice.invoice_aging", "backoffice.set_paycheck_hold", "backoffice.print_paychecks", "backoffice.pay_stub"] as const;
/** One probe each: a press the product must refuse, a race, or one number read from every surface that shows it. */
export const PROBES = ["surfaces", "correct-refused", "correct", "credit-refused", "pay-refused", "writeoff-refused", "writeoff-race", "tax-settings",
  "batch", "credit-bad-input", "over-credit", "refund-refused", "previews-read-only", "credit-parity", "payment-parity", "payment-idempotency",
  "credit-race", "credit-rooms", "void-refused", "void-parity", "give-back-cancel", "opening-twice", "wage-base", "gl-employers", "outside-refund", "apply-credit", "pay-mismatch",
  "change-id", "lock-race", "settle-account", "same-bill"] as const;
const guarded = { client: key, end: day, worker: key, invoice: key.optional(), ops: z.array(z.enum(GUARDED)).min(1) };
const step = <const K extends string, T extends z.ZodRawShape>(kind: K, fields: T) => z.strictObject({
  kind: z.literal(kind), at: at.optional(), mode: z.enum(["replay", "double", "stale", "barrier", "lost"]).optional(),
  expect: z.string().optional(), ...fields,
});
const acts = z.discriminatedUnion("kind", [
  step("record", { job: key, end: day, days: z.array(nonnegative).length(7), shifts: z.boolean().optional(), bonus: nonnegative.optional(),
    /** Grows with output, so California spreads it over every hour worked. Any other bonus is a flat sum. */
    production: z.literal(true).optional(), bonusFrom: day.optional(),
    reimburse: z.strictObject({ expense: nonnegative, mileage: nonnegative, perDiem: nonnegative.optional() }).optional(),
    leave: leave.optional(), leaves: z.array(leave).min(1).optional() }),
  step("csv-hours", { job: key, end: day, days: z.array(nonnegative).length(7) }),
  step("reject-hours", { job: key, end: day, hours: z.string().max(30) }),
  step("punch", { job: key, end: day, day, hours: z.number().min(0.25).max(18), live: z.boolean().optional(),
    missedMeal: z.literal(true).optional() }),
  step("approve", { end: day, jobs: z.array(key).min(1), portal: key.optional(), all: z.literal(true).optional() }),
  step("question", { end: day, job: key }),
  step("attendance", { day, job: key, remove: z.literal(true).optional() }),
  step("call-off", { day, job: key }),
  step("separate", { day, job: key }),
  step("opening", { job: key, day, wages: nonnegative.optional() }),
  /** A week the old provider may have paid: `covered` workers stay held, the others are released to be paid here. */
  step("opening-release", { job: key, end: day, covered: z.literal(true).optional() }),
  step("opening-compare", { job: key }),
  step("opening-review", { job: key, wages: nonnegative }),
  step("opening-correct", { job: key, wages: nonnegative }),
  step("opening-tax", { job: key }),
  step("compare-payroll", { client: key, end: day, payDate: day }),
  step("ach-retry", { client: key, end: day }),
  /** One worker's Social Security number is saved as another's, then put right. */
  step("same-number", { job: key, other: key, end: day }),
  step("bank-wait", { client: key, end: day }),
  step("ach-return-again", { client: key, end: day }),
  /** The worker's account is corrected. The old one stays closed. */
  step("new-bank", { worker: key, routing: z.string().regex(/^\d{9}$/), account: z.string().regex(/^\d{4,17}$/) }),
  /** What each recruiter earned. `unpaid` means no paycheck is locked yet, so nothing is earned on hours. */
  step("commissions", { from: day, through: day, unpaid: z.literal(true).optional() }),
  step("end-early", { job: key, cause: z.enum(["quit"]) }),
  step("new-hire", { from: day, through: day, state }),
  step("aca", { month: day }),
  step("eeo", { end: day }),
  step("i9-copy", { job: key }),
  step("injury", { job: key, day }),
  step("unemployment", { job: key, from: day, through: day }),
  step("finance", { invoice: key }),
  step("refuse-roles", guarded),
  step("refuse-workspace", guarded),
  step("refuse-links", { invoice: key, other: key, job: key, stranger: key }),
  step("refuse-state", { what: z.enum(["void-again", "discard-locked", "lock-again", "paid-again", "issue-stale", "lock-stale", "unrecorded-hours",
    "receipt-again", "refund-too-much", "credit-too-much", "writeoff-too-much", "vendor-again"]), client: key.optional(), end: day.optional(),
    worker: key.optional(), job: key.optional(), invoice: key.optional(), receipt: key.optional() }),
  step("refuse-frequency", { anchor: day }),
  step("w4", { job: key, replacement: z.literal(true).optional() }),
  step("i9", { job: key, reverify: z.literal(true).optional() }),
  step("job-premium", { job: key, pay: nonnegative, bill: nonnegative }),
  step("rate", { job: key, from: day, pay: nonnegative, bill: nonnegative, reprice: z.boolean().optional(),
    end: day.optional(), shiftPay: nonnegative.optional(), shiftBill: nonnegative.optional() }),
  step("move-site", { job: key, from: day, state }),
  step("bill", { client: key, end: day, as: key }),
  step("credit", { invoice: key, amount: nonnegative, as: key, job: key.optional() }),
  step("fee", { client: key, worker: key, amount: nonnegative, as: key,
    terms: z.enum(["retained", "direct"]).optional() }),
  step("convert", { job: key, as: key }),
  step("sick-adjust", { worker: key, day, hours: signed, refused: z.string().optional() }),
  step("unpaid-leave", { job: key, type: z.enum(["fmla", "military", "jury"]), from: day, through: day, refused: z.string().optional() }),
  step("give-back", { client: key, end: day, worker: key, amount: nonnegative, refused: z.string().optional() }),
  step("receipt", {
    client: key, as: key, amount: nonnegative, invoice: key.optional(), msp: nonnegative.optional(),
    oldest: z.literal(true).optional(), employer: key.optional(),
    allocations: z.array(z.strictObject({ invoice: key, amount: nonnegative, msp: nonnegative.optional() })).optional(),
  }),
  step("undo-receipt", { receipt: key }),
  step("writeoff", { invoice: key, amount: nonnegative }),
  step("refund", { client: key, amount: nonnegative, employer: key.optional() }),
  step("export", { from: day, through: day }),
  step("aging", { day }),
  step("review-week", { day, end: day, worker: key, client: key.optional() }),
  step("wc", { job: key, end: day }),
  /** With `written`, only this worker is paid, off-cycle, by a check the firm already wrote. The pay date is the date on it. */
  step("pay", { client: key, end: day, payDate: day.optional(), written: key.optional() }),
  step("hold", { client: key, end: day, worker: key, release: z.literal(true).optional() }),
  /** Every numbered paper check of the client's week, in number order, with its amount in words worked out by hand. */
  step("print-checks", { client: key, end: day, stock: z.enum(["top", "middle"]), words: z.array(z.string()).min(1) }),
  step("redate", { client: key, end: day, worker: key, payDate: day }),
  step("discard", { client: key, end: day, worker: key }),
  step("tax", { retry: z.boolean().optional(), calls: z.number().int().nonnegative().optional() }),
  step("lock", { client: key, end: day, ach: z.boolean().optional(),
    /** Record the check this worker already holds, by its number. */
    written: z.strictObject({ worker: key, number: z.string().regex(/^\d+$/) }).optional() }),
  step("paper-check", { client: key, end: day, worker: key, number: z.string().regex(/^\d+$/), check: z.string().optional(), positivePay: z.literal(true).optional() }),
  step("recover", { client: key, end: day, worker: key, limit: nonnegative.optional(),
    choice: z.enum(["later_pay", "outside", "waive"]).optional(), repeat: z.string().optional() }),
  step("meal", { job: key, day, end: day, rest: z.literal(true).optional(), waive: z.literal(true).optional() }),
  /** Read one report or document and tie it to the same books as every other act. */
  step("report", { of: z.enum(REPORTS), client: key.optional(), job: key.optional(), worker: key.optional(), invoice: key.optional(),
    end: day.optional(), from: day.optional(), through: day.optional(), amount: nonnegative.optional() }),
  step("release-billing", { job: key, end: day }),
  step("no-meal-offer", { job: key, day, end: day }),
  step("void", { client: key, end: day, worker: key }),
  step("ach", { client: key, end: day, payDate: day, prepared: day, returned: z.boolean().optional(), code: z.enum(["R01", "R02", "R03", "R07"]).optional(), sent: z.literal(true).optional(),
    prenote: z.literal(true).optional(), voidFile: z.literal(true).optional() }),
  step("vendor", { company: key, invoice: key, end: day, issue: z.boolean().optional(), pay: z.boolean().optional() }),
  step("register", { end: day, period: z.enum(["quarter", "year", "ytd"]) }),
  step("certified", { job: key, end: day }),
  step("attack", { what: z.enum(PROBES), client: key.optional(), end: day.optional(), worker: key.optional(), job: key.optional(),
    invoice: key.optional(), invoices: z.array(key).min(1).optional(), amount: nonnegative.optional(),
    from: day.optional(), through: day.optional() }),
  step("start", { job: key, from: day }),
  /** `weeks` of presses chosen by the seed. The result replaces this act with the presses actually made. */
  step("swarm", { from: day, weeks: z.number().int().min(1).max(52) }),
  /** Copies of the whole firm that go their own way from here. Each inner list is one copy's presses. */
  step("branch", { width: z.number().int().min(1).max(4).optional(), branches: z.array(z.array(z.unknown())).optional() }),
  /** Stop every fault, finish all open work, let a night pass, and look for anything left behind. */
  step("heal", {}),
]);
const workload = z.strictObject({
  version: z.literal(1), seed: z.number().int().min(0).max(4_294_967_295), start: at, zone: z.string(),
  employers: z.array(employer).min(1), clients: z.array(client), workers: z.array(worker), jobs: z.array(job),
  acts: z.array(acts).min(1), unshifted: z.literal(true).optional(), biweeklyAnchor: day.optional(),
  nativeOnboarding: z.literal(true).optional(),
  commissions: z.array(z.strictObject({ who: z.enum(["steve", "tim"]), share: z.number().int().min(1).max(100), rate: nonnegative })).min(1).optional(),
  sickSize: z.enum(["1–4", "5–99", "100+"]).optional(),
  /** Days each worker was employed before the first week, 60 unless a rule needs longer service. */
  tenure: z.number().int().min(1).max(400).optional(),
});
export const WORKLOAD_SCHEMA = z.toJSONSchema(workload);
export type Workload = z.infer<typeof workload>;
export type Act = z.infer<typeof acts>;
export type Job = z.infer<typeof job>;
export interface Run {
  id: string; workload: Workload; plant?: string; target?: string; targetCheck?: string; control?: string; generated?: true;
}

export function decode(value: unknown): Workload {
  const w = workload.parse(value);
  new Intl.DateTimeFormat("en", { timeZone: w.zone });
  if (w.biweeklyAnchor && new Date(w.biweeklyAnchor).getUTCDay() !== 0) throw new Error("Biweekly anchor must be a Sunday");
  const keys = (rows: readonly { id: string }[]) => {
    const ids = new Set(rows.map(({ id }) => id));
    if (ids.size !== rows.length) throw new Error("Duplicate workload key");
    return ids;
  };
  const employers = keys(w.employers), workers = keys(w.workers), jobs = keys(w.jobs), clients = keys(w.clients);
  for (const v of w.workers) if (!employers.has(v.employer)) throw new Error(`Unknown employer of ${v.id}`);
  for (const j of w.jobs) if (!clients.has(j.client) || !workers.has(j.worker) || (j.vendor && !clients.has(j.vendor)))
    throw new Error(`Unknown party on job ${j.id}`);
  const named = new Set<string>();
  const recorded = new Set<string>();
  let clock = Date.parse(w.start);
  for (const a of w.acts) {
    if (a.kind === "branch") for (const list of a.branches ?? []) for (const act of list) if ("at" in acts.parse(act)) throw new Error("A branch shares its parent's clock");
    if (a.mode === "barrier" && (!w.unshifted || !["bill", "pay"].includes(a.kind)))
      throw new Error("A lock barrier needs an unshifted invoice or paycheck press");
    if (a.kind === "record" && a.bonusFrom &&
        (!a.bonus || !w.biweeklyAnchor || a.bonusFrom !== addDay(a.end, -13) ||
          (Date.parse(a.end) - Date.parse(w.biweeklyAnchor)) % (14 * 86400000) !== 0))
      throw new Error("A dated bonus fixture must span both whole weeks of a biweekly run");
    if (a.kind === "recover" && ((a.choice ?? "later_pay") === "later_pay") !== (a.limit !== undefined))
      throw new Error("A recovery limit belongs only to a later-pay decision");
    const exhausted = a.kind === "lock" && a.ach && a.expect === "ach_file_id_exhausted" && !a.mode;
    if ((a.mode === "stale" || a.expect !== undefined) && !exhausted && !["record", "bill", "pay"].includes(a.kind))
      throw new Error(`${a.kind} does not accept a stale token or an expected refusal`);
    if (a.mode && (["tax", "export", "register", "certified", "ach", "no-meal-offer", "report", "bank-wait", "ach-retry", "same-number",
      "opening-compare", "opening-review", "opening-tax", "compare-payroll", "ach-return-again", "new-bank", "commissions", "aca", "eeo", "i9-copy", "finance", "new-hire", "print-checks",
      "refuse-roles", "refuse-workspace", "refuse-links", "refuse-state", "refuse-frequency", "attack", "start", "swarm", "branch", "heal"].includes(a.kind) ||
      (a.kind === "vendor" && !a.issue && !a.pay)))
      throw new Error(`${a.kind} has no press for ${a.mode}`);
    for (const name of ["job", "worker", "client", "company", "portal", "employer"] as const) {
      const value = (a as Partial<Record<typeof name, string>>)[name];
      if (value && !(name === "job" ? jobs : name === "worker" ? workers : name === "employer" ? employers : clients).has(value))
        throw new Error(`Unknown ${name} ${value}`);
    }
    const written = a.kind === "pay" ? a.written : a.kind === "lock" ? a.written?.worker : undefined;
    if (written && !workers.has(written)) throw new Error(`Unknown worker ${written}`);
    if (a.kind === "approve" && a.jobs.some((id) => !recorded.has(`${id}/${a.end}`)))
      throw new Error(`Approval has no prior hours in ${a.end}`);
    if ((a.kind === "record" || a.kind === "punch" || a.kind === "csv-hours") && a.mode !== "stale" && (!a.expect || a.expect === "recorded"))
      recorded.add(`${a.job}/${a.end}`);
    if (a.at) {
      const next = Date.parse(a.at);
      if (w.unshifted || clock > next) throw new Error(`Out-of-order workload clock at ${a.at}`);
      clock = next;
    }
    for (const ref of [
      "invoice" in a ? a.invoice : undefined, "receipt" in a ? a.receipt : undefined,
      ...(a.kind === "receipt" ? (a.allocations ?? []).map((p) => p.invoice) : []), ...(a.kind === "attack" ? a.invoices ?? [] : []),
    ]) if (ref && !named.has(ref)) throw new Error(`Unbound document reference ${ref}`);
    if ("as" in a && a.mode !== "stale" && (!a.expect || a.expect === "issued")) {
      if (named.has(a.as)) throw new Error(`Duplicate document reference ${a.as}`);
      named.add(a.as);
    }
  }
  return w;
}

const start = "2026-12-14T11:00:00Z", end = "2026-12-20";
const open = "2026-12-21T16:00:00Z";
const full = ["8", "8", "8", "8", "8", "0", "0"];
const nine = ["9", "9", "9", "9", "9", "0", "0"];
const weekdays = (values: number[]) => Array.from({ length: 7 }, (_, i) => String(values[i] ?? 0));
const addDay = (d: string, n: number) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
const noon = (d: string) => `${d}T17:00:00Z`;
const replay = "replay" as const;
const must = <T>(value: T | undefined, id: string): T => {
  if (value === undefined) throw new Error(`Unknown case ${id}`);
  return value;
};
const base = (jobs: Job[], acts: Act[], extra?: Partial<Workload>): Workload => ({
  version: 1, seed: 0, start, zone: "America/New_York",
  employers: [{ id: "firm", name: "Fixture Staffing" }],
  clients: [...new Set(jobs.map((j) => j.client))].map((id) => ({ id })),
  workers: [...new Set(jobs.map((j) => j.worker))].map((id) => ({ id, employer: "firm" })),
  jobs, acts, ...extra,
});
const jobAt = (state: Job["state"], pay: string, bill: string, n = 1): Job =>
  ({ id: `job-${n}`, client: `client-${n}`, worker: "pat", state, pay, bill });
const record = (days: string[], extra?: Partial<Extract<Act, { kind: "record" }>>): Act =>
  ({ kind: "record", job: "job-1", end, at: open, days, mode: replay, ...extra });
const approved = (jobs = ["job-1"]): Act => ({ kind: "approve", end, jobs, mode: replay });
const lock: Act = { kind: "lock", client: "client-1", end };
const issue = (at?: string): Act => ({ kind: "bill", client: "client-1", end, as: "invoice", mode: replay, at });
const pay: Act = { kind: "pay", client: "client-1", end, mode: replay };
const tax: Act = { kind: "tax" };
const book: Act = { kind: "export", from: "2026-12-21", through: "2026-12-23", at: noon("2026-12-24") };
const simple = (site: Job["state"], wage: string, bill: string, hours: number[], billIt = true) => {
  const live = site === "CA";
  const recorded: Act[] = live ? hours.flatMap((hours, i): Act[] => {
    const day = addDay(end, i - 6);
    return hours ? [{ kind: "punch", job: "job-1", end, day, hours, live, at: `${day}T16:00:00Z`, mode: replay }] : [];
  }) : [record(weekdays(hours))];
  return base([jobAt(site, wage, bill)], [
    ...recorded, { ...approved(), at: open }, ...(billIt ? [issue()] : []), pay, tax,
  ], live ? { zone: "America/Los_Angeles" } : undefined);
};
const receipt: Act = {
  kind: "receipt", client: "client-1", as: "check", invoice: "invoice", amount: "1000", at: noon("2026-12-23"), mode: replay,
};
const reverse: Act = { kind: "undo-receipt", receipt: "check", mode: replay };
const pa45 = (reverseIt: boolean): Workload => base([jobAt("PA", "30", "45")], [
  ...nine.flatMap((hours, i): Act[] => hours === "0" ? [] :
    [{ kind: "punch", job: "job-1", end, day: addDay(end, i - 6), hours: Number(hours), at: open, mode: replay }]),
  { ...approved(), portal: "client-1" }, issue(), pay,
  { kind: "tax", retry: true, calls: 1 }, { kind: "tax", calls: 1, at: "2026-12-21T16:29:00Z" },
  { kind: "tax", calls: 2, at: "2026-12-21T16:30:00Z" },
  { kind: "tax", calls: 2, at: "2026-12-22T16:30:00Z" },
  receipt, ...(reverseIt ? [reverse] : []), book,
]);
const premium = (worked: string, edited: string, savedFirst: boolean): Workload => {
  const edit: Act = { kind: "job-premium", job: "job-1", pay: edited, bill: edited, at: open, mode: replay };
  const saved = record(full, { shifts: true });
  return base([{ ...jobAt("PA", "20", "45"), shiftPay: worked, shiftBill: worked }], [
    ...(savedFirst ? [saved, edit] : [edit, saved]), approved(), issue(), pay, tax,
  ]);
};

const golden: Record<string, Workload> = {
  "1": pa45(false),
  "2": simple("CA", "40", "60", [10, 8, 8, 8, 8]),
  "3": simple("CA", "20", "30", [13]),
  "4": base([jobAt("PA", "20", "30"), jobAt("PA", "30", "45", 2)], [
    record(weekdays([8, 8, 8, 1])),
    record(weekdays([0, 0, 0, 7, 8, 5]), { job: "job-2" }),
    approved(["job-1", "job-2"]), issue(), { kind: "bill", client: "client-2", end, as: "b-invoice", mode: replay }, pay, tax,
  ]),
  "5": base([jobAt("PA", "20", "30")], [record(nine, { bonus: "100" }), approved(), issue(), pay, tax]),
  "6": base([jobAt("PA", "25", "40")], [
    record(full), approved(), pay, tax,
    record(weekdays([8, 8, 8, 8, 8, 4]), { at: noon("2026-12-22") }), approved(), pay, tax,
  ]),
  "7": { ...simple("PA", "50", "75", [9, 9, 9, 9, 9], false),
    workers: [{ id: "pat", employer: "firm", contractor: true }] },
  "9": simple("CA", "20", "30", [6, 6, 6, 6, 6, 6, 9]),
  "receipt-reversal": pa45(true),
  "9a": premium("5", "2", false),
  "9b": premium("2", "5", false),
  "9c": premium("5", "2", true),
  "pa-oh": base([jobAt("PA", "40", "50")], [
    { kind: "move-site", job: "job-1", from: "2026-12-16", state: "OH", mode: replay },
    record(weekdays([8, 0, 0, 8])), approved(), issue(), book,
  ]),
  "sales-credit": base([jobAt("PA", "28", "40")], [
    record(weekdays([5, 5, 5, 5, 5])), approved(), issue(),
    { kind: "credit", invoice: "invoice", as: "credit", amount: "150", mode: replay },
    record(weekdays([5, 5, 5, 5, 4]), { at: noon("2026-12-22") }), approved(),
    { ...issue(), as: "reissue" }, book,
  ], { clients: [{ id: "client-1", tax: "6", paServiceFee: true }] }),
  "noncash": base([jobAt("PA", "25", "125")], [
    record(full), approved(), issue(), { ...receipt, amount: "4800", msp: "150" },
    { kind: "writeoff", invoice: "invoice", amount: "50", mode: replay }, book,
  ]),
  "vendor": base([{ ...jobAt("PA", "40", "100"), vendor: "vendor" }], [
    record(full), approved(), issue(), { kind: "vendor", company: "vendor", invoice: "invoice", end, issue: true },
    { ...receipt, amount: "3850", msp: "150" }, { kind: "vendor", company: "vendor", invoice: "invoice", end },
    reverse, { kind: "vendor", company: "vendor", invoice: "invoice", end },
    { kind: "receipt", client: "client-1", invoice: "invoice", as: "short-receipt", amount: "3950",
      at: "2026-12-24T17:00:00Z" },
    { kind: "writeoff", invoice: "invoice", amount: "50", mode: replay },
    { kind: "vendor", company: "vendor", invoice: "invoice", end, pay: true },
  ], { clients: [{ id: "client-1" }, { id: "vendor", vendorTerms: 7 }] }),
  "deduction": base([jobAt("PA", "20", "30")], [
    record(full), approved(), pay, tax, { kind: "lock", client: "client-1", end },
  ], { workers: [{ id: "pat", employer: "firm", deduction: { installment: "100", cap: "55" } }] }),
  "ach": base([jobAt("PA", "20", "30")], [
    record(full), approved(), { ...pay, payDate: "2026-12-26" }, tax,
    { kind: "lock", client: "client-1", end, ach: true },
    { kind: "ach", client: "client-1", end, payDate: "2026-12-26", prepared: "2026-12-21", returned: true },
  ], { workers: [{ id: "pat", employer: "firm", bank: { account: "0001111", split: "200" } }] }),
  "wh347": base([{ ...jobAt("PA", "20", "30"), certified: true }], [
    record(["8", "8", "8", "8", "8", "2", "0"]), approved(), pay, tax,
    { kind: "lock", client: "client-1", end }, { kind: "certified", job: "job-1", end },
  ]),
  "year-end": base([jobAt("PA", "20", "30")], [
    record(full), approved(), { ...pay, payDate: "2026-12-22" }, tax, { kind: "lock", client: "client-1", end },
    record(full, { end: "2026-12-27", at: noon("2026-12-28") }), { ...approved(), end: "2026-12-27" },
    { ...pay, end: "2026-12-27", payDate: "2027-01-04" }, tax,
    { kind: "lock", client: "client-1", end: "2026-12-27" },
    { kind: "register", period: "quarter", end: "2026-12-31" },
    { kind: "register", period: "year", end: "2027-12-31" },
  ]),
  "void-reissue": base([jobAt("PA", "20", "30")], [
    record(full), approved(), pay, tax, { kind: "lock", client: "client-1", end },
    { kind: "void", client: "client-1", end, worker: "pat", mode: replay },
    pay, tax, { kind: "lock", client: "client-1", end },
  ]),
  "dated-rate": base([jobAt("PA", "20", "30")], [
    { kind: "rate", job: "job-1", from: "2026-12-16", pay: "24", bill: "36", mode: replay },
    record(full), approved(), issue(), pay, tax,
  ]),
  "rate-chain": base([jobAt("OH", "20", "30")], [
    record(full), approved(), issue(),
    { kind: "rate", job: "job-1", from: "2026-12-16", pay: "24", bill: "36", end, reprice: true, mode: replay },
    { ...issue(), as: "corrected" }, pay, tax,
    { kind: "rate", job: "job-1", from: "2026-12-23", pay: "28", bill: "42", mode: replay },
    record(full, { end: "2026-12-27", at: noon("2026-12-28") }), { ...approved(), end: "2026-12-27" },
    { ...issue(), as: "next-week", end: "2026-12-27" }, { ...pay, end: "2026-12-27" }, tax,
  ]),
  "unapplied": base([jobAt("PA", "20", "30")], [
    record(full), approved(), issue(),
    { ...receipt, invoice: undefined, amount: "1350" },
    { kind: "refund", client: "client-1", amount: "75", mode: replay }, book,
  ]),
  "negative-net": base([jobAt("PA", "20", "30")], [
    record(weekdays([1])), approved(), pay, tax,
  ]),
  "recovery": base([jobAt("PA", "20", "30")], [
    record(full), approved(), { ...pay, payDate: "2026-12-21" }, tax, { kind: "lock", client: "client-1", end },
    { kind: "paper-check", client: "client-1", end, worker: "pat", number: "101", mode: replay },
    record(weekdays([8, 8, 8, 8, 4]), { at: noon("2026-12-22") }), approved(),
    { kind: "recover", client: "client-1", end, worker: "pat", limit: "60", mode: replay },
    record(full, { end: "2026-12-27", at: noon("2026-12-28") }), { ...approved(), end: "2026-12-27" },
    { ...pay, end: "2026-12-27", payDate: "2026-12-28" }, tax,
  ]),
  "dst-week": base([jobAt("PA", "30", "45")], [
    { kind: "punch", job: "job-1", end: "2027-03-14", day: "2027-03-14", at: "2027-03-14T06:00:00Z", hours: 2, live: true },
    { kind: "punch", job: "job-1", end: "2027-03-14", day: "2027-03-14", at: "2027-03-15T00:15:00Z", hours: 2, live: true },
    { ...approved(), end: "2027-03-14", at: "2027-03-15T16:00:00Z" },
    { ...issue(), end: "2027-03-14" }, { ...pay, end: "2027-03-14" }, tax,
  ], { start: "2027-03-08T16:00:00Z" }),
  "day-rate": base([{ ...jobAt("OH", "300", "450"), unit: "day" }], [
    record(weekdays([10, 10, 10, 10, 10])), approved(), issue(), pay, tax,
  ]),
  "fixed-week": base([{ ...jobAt("PA", "1000", "450"), unit: "week" }], [
    record(weekdays([10, 10, 10, 10, 10])), approved(), issue(), pay, tax,
  ]),
  "biweekly": base([jobAt("PA", "20", "30")], [
    record(nine),
    approved(),
    record(weekdays([7, 7, 7, 7, 7]), { end: "2026-12-27", at: noon("2026-12-28") }),
    { ...approved(), end: "2026-12-27" }, { ...pay, end: "2026-12-27" }, tax,
    { kind: "lock", client: "client-1", end: "2026-12-27" },
  ], { biweeklyAnchor: "2026-12-27" }),
  "state-rules": base(
    [
      { ...jobAt("AK", "20", "30"), worker: "alaska" },
      { ...jobAt("CO", "20", "30", 2), worker: "colorado" },
      { ...jobAt("NV", "16", "30", 3), worker: "nevada" },
      { ...jobAt("KY", "20", "30", 4), worker: "kentucky" },
    ],
    [
      record(weekdays([10, 8, 8, 8, 8])),
      record(weekdays([13, 13, 13]), { job: "job-2" }),
      record(weekdays([10, 4, 12, 12, 6]), { job: "job-3" }),
      record(weekdays([6, 6, 6, 6, 6, 6, 6]), { job: "job-4" }),
      approved(["job-1", "job-2", "job-3", "job-4"]),
      ...[1, 2, 3, 4].flatMap((i): Act[] => [
        { kind: "bill", client: `client-${i}`, end, as: `invoice-${i}` },
        { kind: "pay", client: `client-${i}`, end }, tax,
      ]),
    ],
  ),
};

const week0 = "2026-12-13", week2 = "2026-12-27", week3 = "2027-01-03", week4 = "2027-01-10";
const closes = (end: string) => noon(addDay(end, 1));
/** One worker's whole week for client-1: hours, approval, check, tax and lock. */
const paidWeek = (end: string, days: string[], extra?: Partial<Extract<Act, { kind: "record" }>>): Act[] => [
  record(days, { end, at: closes(end), ...extra }), { ...approved(), end }, { ...pay, end, payDate: addDay(end, 1) }, tax, { ...lock, end },
];
const sick = (days: string[]) => days.map((date) => ({ date, hours: "8", origin: "sick" as const }));
/** $757.50 and $557.50, as a bank reads them. */
const PRINTED = ["Seven Hundred Fifty-Seven and 50/100 Dollars", "Five Hundred Fifty-Seven and 50/100 Dollars"];
const fein = "12-3456789";
const cedar = [{ id: "firm", name: "Fixture Staffing", fein }];

Object.assign(golden, {
  "sick-ca": base([jobAt("CA", "20", "30")], [
    ...paidWeek(end, full),
    { kind: "sick-adjust", worker: "pat", day: addDay(week2, -5), hours: "1", at: closes(week2), mode: replay },
    ...paidWeek(week2, weekdays([0, 8, 8, 8, 8]), { leaves: sick([addDay(week2, -6)]) }),
    { kind: "sick-adjust", worker: "pat", day: week2, hours: "-10", refused: "conflict" },
    ...paidWeek(week3, weekdays([0, 8, 8, 8, 8]), { leaves: sick([addDay(week3, -6)]) }),
    { kind: "unpaid-leave", job: "job-1", type: "jury", from: addDay(week3, -5), through: addDay(week3, -4), refused: "conflict" },
    { kind: "unpaid-leave", job: "job-1", type: "jury", from: addDay(week4, -6), through: addDay(week4, -5), mode: replay },
  ], { zone: "America/Los_Angeles", employers: cedar, tenure: 120,
    workers: [{ id: "pat", employer: "firm", sick: { place: "CA", opening: "7" } }] }),
  "sick-ny": base([{ ...jobAt("NY", "20", "30"), upstate: true }], [
    ...paidWeek(end, full),
    ...paidWeek(week2, weekdays([]), { leaves: sick([6, 5, 4, 3, 2].map((n) => addDay(week2, -n))) }),
    ...paidWeek(week3, weekdays([0, 8, 8]), { leaves: sick([addDay(week3, -6)]) }),
    ...paidWeek(week4, weekdays([0, 8, 8, 8, 8]), { leaves: sick([addDay(week4, -6)]) }),
  ], { employers: cedar, sickSize: "5–99", workers: [{ id: "pat", employer: "firm", sick: { place: "NY", opening: "48" } }] }),
  "meal-ca": base([jobAt("CA", "20", "30"), { ...jobAt("CA", "30", "45", 2), client: "client-1" }], [
    { kind: "punch", job: "job-1", end, day: addDay(end, -6), hours: 8, at: open, missedMeal: true, mode: replay },
    { kind: "punch", job: "job-2", end, day: addDay(end, -5), hours: 8, missedMeal: true, mode: replay },
    approved(["job-1", "job-2"]),
    { kind: "meal", job: "job-1", end, day: addDay(end, -6), mode: replay },
    { kind: "meal", job: "job-1", end, day: addDay(end, -6), rest: true, mode: replay },
    { kind: "meal", job: "job-2", end, day: addDay(end, -5), mode: replay },
    { kind: "meal", job: "job-2", end, day: addDay(end, -5), waive: true, mode: replay },
    pay, tax, lock, { ...book, from: "2026-12-21" },
  ], { zone: "America/Los_Angeles" }),
  "meal-or-wa": base([jobAt("OR", "20", "30"), { ...jobAt("WA", "20", "30", 2), worker: "sam" }], [
    { kind: "punch", job: "job-1", end, day: addDay(end, -6), hours: 8, at: open, missedMeal: true },
    { kind: "punch", job: "job-2", end, day: addDay(end, -6), hours: 8, missedMeal: true },
    approved(["job-1", "job-2"]),
    { kind: "no-meal-offer", job: "job-1", end, day: addDay(end, -6) },
    { kind: "no-meal-offer", job: "job-2", end, day: addDay(end, -6) },
    pay, { ...pay, client: "client-2" }, tax,
  ], { zone: "America/Los_Angeles" }),
  "give-back": base([jobAt("PA", "20", "30")], [
    ...paidWeek(end, full),
    { kind: "give-back", client: "client-1", end, worker: "pat", amount: "100.01", refused: "conflict" },
    { kind: "give-back", client: "client-1", end, worker: "pat", amount: "30", mode: replay },
    ...paidWeek(week2, full),
    { kind: "give-back", client: "client-1", end, worker: "pat", amount: "70.01", refused: "conflict" },
    ...paidWeek(week3, full),
    { kind: "register", end: "2027-12-31", period: "year" },
    { kind: "export", from: "2026-12-21", through: "2027-01-04", at: noon("2027-01-05") },
  ], { workers: [{ id: "pat", employer: "firm", deduction: { installment: "100" } }] }),
  "forgive": base([jobAt("PA", "20", "30")], [
    ...paidWeek(end, full), { kind: "paper-check", client: "client-1", end, worker: "pat", number: "101" },
    record(weekdays([8, 8, 8, 8, 4]), { at: noon("2026-12-22") }), approved(),
    { kind: "recover", client: "client-1", end, worker: "pat", limit: "60", mode: replay },
    ...paidWeek(week2, full), { kind: "paper-check", client: "client-1", end: week2, worker: "pat", number: "102" },
    { kind: "recover", client: "client-1", end, worker: "pat", choice: "waive", mode: replay, repeat: "conflict" },
    ...paidWeek("2027-01-03", full),
    { kind: "export", from: "2026-12-21", through: "2027-01-04", at: noon("2027-01-05") },
  ]),
  "books": base([jobAt("PA", "20", "30")], [
    record(full), approved(),
    { kind: "report", of: "unbilled", client: "client-1" }, { kind: "report", of: "payroll-clients", end },
    { kind: "report", of: "ai-review", client: "client-1", end },
    issue(),
    { kind: "report", of: "unbilled", client: "client-1" }, { kind: "report", of: "po-usage", job: "job-1" },
    { kind: "report", of: "invoice-pdf", invoice: "invoice" }, { kind: "report", of: "draft-invoice", invoice: "invoice" },
    { ...pay, payDate: "2026-12-21" }, tax, lock, { kind: "report", of: "payroll-clients", end },
    { kind: "paper-check", client: "client-1", end, worker: "pat", number: "201" },
    { kind: "report", of: "payroll-clients", end }, { kind: "report", of: "hours", job: "job-1", end },
    { kind: "report", of: "tax-owed", from: "2026-12-21", through: "2026-12-31" },
    { kind: "credit", invoice: "invoice", as: "credit", amount: "150", mode: replay, at: noon("2026-12-22") },
    { kind: "report", of: "credit-room", invoice: "invoice" },
    { kind: "report", of: "payment-preview", client: "client-1", invoice: "invoice", amount: "1200" },
    { kind: "report", of: "payment-preview", client: "client-1", invoice: "invoice", amount: "100" },
    { kind: "report", of: "portal-invoices", client: "client-1", invoice: "invoice" },
    { ...receipt, amount: "1113" }, { kind: "receipt", client: "client-1", as: "deposit", amount: "50" },
    { kind: "report", of: "refund-room", client: "client-1" },
    { kind: "report", of: "sales-tax", from: "2026-12-21", through: "2026-12-22", at: noon("2026-12-24") },
    { kind: "report", of: "download-accounting", from: "2026-12-21", through: "2026-12-23" },
  ], { employers: cedar, clients: [{ id: "client-1", tax: "6", split: true }] }),
  "stubs": base([jobAt("PA", "20", "30")], [
    { kind: "w4", job: "job-1", at: open }, { kind: "report", of: "w4-copy", job: "job-1" },
    ...paidWeek(end, full), ...paidWeek(week2, full), { kind: "report", of: "stubs", job: "job-1" },
  ]),
  "stubs-voided": base([jobAt("PA", "20", "30")], [
    ...paidWeek(end, full), { kind: "void", client: "client-1", end, worker: "pat", mode: replay }, { kind: "report", of: "stubs", job: "job-1" },
    { ...pay, payDate: "2026-12-22", at: noon("2026-12-22") }, tax, lock, { kind: "report", of: "stubs", job: "job-1" },
  ]),
  "paycheck-hold": base([jobAt("PA", "20", "30"), { ...jobAt("PA", "20", "30", 2), worker: "sam", client: "client-1" }], [
    record(full), record(weekdays([8, 8, 8, 6]), { job: "job-2" }), approved(["job-1", "job-2"]),
    { kind: "hold", client: "client-1", end, worker: "pat", mode: replay },
    { ...pay, payDate: "2026-12-21" }, tax, lock, { kind: "report", of: "payroll-clients", end },
    { kind: "hold", client: "client-1", end, worker: "pat", release: true, mode: replay },
    { ...pay, payDate: "2026-12-22", at: noon("2026-12-22") }, tax, lock,
    { kind: "register", end: "2026-12-31", period: "quarter" }, book,
  ], { employers: cedar }),
  "paper-print": base([jobAt("PA", "20", "30"), { ...jobAt("PA", "20", "30", 2), worker: "sam", client: "client-1" },
    { ...jobAt("PA", "20", "30", 3), worker: "lee", client: "client-1" }], [
    record(weekdays([8, 8, 8, 8, 4])), record(full, { job: "job-2" }), record(weekdays([8, 8, 8, 6]), { job: "job-3" }), approved(["job-1", "job-2", "job-3"]),
    { ...pay, payDate: "2026-12-21", written: "pat" }, tax, { ...lock, written: { worker: "pat", number: "5001" }, mode: replay },
    { ...pay, payDate: "2026-12-22", at: noon("2026-12-22") }, tax, lock,
    { kind: "paper-check", client: "client-1", end, worker: "sam", number: "0998" },
    { kind: "paper-check", client: "client-1", end, worker: "lee", number: "0999", positivePay: true },
    { kind: "print-checks", client: "client-1", end, stock: "top", words: PRINTED }, { kind: "print-checks", client: "client-1", end, stock: "middle", words: PRINTED },
    ...["job-1", "job-2"].map((job): Act => ({ kind: "report", of: "stubs", job })),
    { kind: "register", end: "2026-12-31", period: "quarter" }, book,
  ], { employers: cedar }),
  "same-number": base([jobAt("PA", "20", "30"), { ...jobAt("PA", "20", "30", 2), worker: "sam", client: "client-1" }], [
    record(full), record(full, { job: "job-2" }), approved(["job-1", "job-2"]), { kind: "same-number", job: "job-2", other: "job-1", end },
    { ...pay, payDate: "2026-12-21" }, tax, lock,
  ]),
  "release-billing": base([jobAt("PA", "20", "30")], [
    record(full), { kind: "question", job: "job-1", end }, { kind: "release-billing", job: "job-1", end, mode: replay },
    issue(), approved(), { ...pay, payDate: "2026-12-21" }, tax, lock, book,
  ]),
  "placement-fees": base([{ ...jobAt("PA", "20", "30"), convertFee: "3000" }], [
    record(full), approved(), issue(),
    { kind: "fee", client: "client-2", worker: "pat", amount: "5000", as: "direct", terms: "direct", mode: replay },
    { kind: "convert", job: "job-1", as: "hired", mode: replay },
    { ...receipt, client: "client-2", invoice: "direct", amount: "5300" },
    { kind: "aging", day: "2026-12-23" }, book,
  ], { clients: [{ id: "client-1" }, { id: "client-2", tax: "6" }] }),
  "ach-retry": base([jobAt("PA", "20", "30")], [
    record(full), approved(), { ...pay, payDate: "2026-12-23" }, tax, { ...lock, ach: true },
    { kind: "ach-retry", client: "client-1", end },
    { kind: "ach", client: "client-1", end, payDate: "2026-12-23", prepared: "2026-12-21" },
  ], { workers: [{ id: "pat", employer: "firm", bank: { account: "0001111" } }] }),
  "ach-prenote": base([jobAt("PA", "20", "30")], [
    record(full, { end: week0 }), { ...approved(), end: week0 }, { ...pay, end: week0, payDate: "2026-12-22" }, tax,
    { ...lock, end: week0, ach: true },
    { kind: "ach", client: "client-1", end: week0, payDate: "2026-12-22", prepared: "2026-12-21", prenote: true },
    { kind: "paper-check", client: "client-1", end: week0, worker: "pat", number: "301" },
    record(full, { at: noon("2026-12-23") }), approved(), { ...pay, payDate: "2026-12-24" }, tax,
    { ...lock, ach: true }, { kind: "bank-wait", client: "client-1", end },
    { kind: "paper-check", client: "client-1", end, worker: "pat", number: "302" },
    record(full, { end: week2, at: noon("2026-12-28") }), { ...approved(), end: week2 }, { ...pay, end: week2, payDate: "2026-12-30" }, tax,
    { ...lock, end: week2, ach: true },
    { kind: "ach", client: "client-1", end: week2, payDate: "2026-12-30", prepared: "2026-12-28" },
  ], { workers: [{ id: "pat", employer: "firm", bank: { account: "0001111", untested: true } }] }),
  "ach-return": base([jobAt("PA", "20", "30")], [
    record(full), approved(), { ...pay, payDate: "2026-12-23" }, tax, { ...lock, ach: true },
    { kind: "ach", client: "client-1", end, payDate: "2026-12-23", prepared: "2026-12-21", returned: true },
    { kind: "ach-return-again", client: "client-1", end },
    { kind: "report", of: "payroll-clients", end },
    { kind: "paper-check", client: "client-1", end, worker: "pat", number: "303", mode: replay },
    { kind: "report", of: "payroll-clients", end }, book,
  ], { workers: [{ id: "pat", employer: "firm", bank: { account: "0001111" } }] }),
  // The new account is tested on next week's file. Only then may last week's returned pay go there.
  "ach-redeposit": base([jobAt("PA", "20", "30")], [
    record(full, { end: week0, at: closes(week0) }), { ...approved(), end: week0 }, { ...pay, end: week0, payDate: "2026-12-16" }, tax, { ...lock, end: week0, ach: true },
    { kind: "ach", client: "client-1", end: week0, payDate: "2026-12-16", prepared: "2026-12-14", returned: true },
    { kind: "new-bank", worker: "pat", routing: "026009593", account: "0003333" },
    record(full, { at: open }), approved(), { ...pay, payDate: "2026-12-22" }, tax, { ...lock, ach: true },
    { kind: "ach", client: "client-1", end, payDate: "2026-12-22", prepared: "2026-12-21", prenote: true },
    { kind: "paper-check", client: "client-1", end, worker: "pat", number: "304", mode: replay },
    { ...lock, end: week0, ach: true, at: noon("2026-12-28") }, { kind: "ach-retry", client: "client-1", end: week0 },
    { kind: "ach", client: "client-1", end: week0, payDate: "2026-12-16", prepared: "2026-12-28", sent: true },
    { kind: "report", of: "payroll-clients", end: week0 }, { kind: "report", of: "payroll-clients", end },
    { kind: "export", from: "2026-12-14", through: "2026-12-28", at: noon("2026-12-29") },
  ], { workers: [{ id: "pat", employer: "firm", bank: { account: "0001111" } }] }),
  "commissions": base([jobAt("PA", "20.55", "31.15")], [
    record(full), approved(), issue(), { kind: "commissions", from: "2026-12-21", through: "2026-12-23", unpaid: true },
    { ...pay, payDate: "2026-12-21" }, tax, lock,
    { kind: "fee", client: "client-2", worker: "pat", amount: "5000.55", as: "direct", terms: "direct" },
    { kind: "credit", invoice: "invoice", as: "credit", amount: "150" },
    { kind: "commissions", from: "2026-12-21", through: "2026-12-23" },
  ], { clients: [{ id: "client-1", tax: "6" }, { id: "client-2" }],
    commissions: [{ who: "steve", share: 60, rate: "7.5" }, { who: "tim", share: 40, rate: "5" }] }),
  "opening": base([jobAt("PA", "20", "30"), { ...jobAt("PA", "20", "30", 2), worker: "sam" }], [
    record(full, { end: week0, at: closes(week0) }), record(full, { end: week0, job: "job-2", at: closes(week0) }), { ...approved(["job-1", "job-2"]), end: week0 },
    { kind: "opening", job: "job-1", day: week0, wages: "184100" },
    { kind: "opening-compare", job: "job-1" },
    { kind: "opening-release", job: "job-1", end: week0, covered: true },
    { kind: "opening-release", job: "job-2", end: week0, mode: replay },
    { kind: "compare-payroll", client: "client-2", end: week0, payDate: "2026-12-14" },
    { ...pay, client: "client-2", end: week0, payDate: "2026-12-14" }, tax, { ...lock, client: "client-2", end: week0 },
    { kind: "opening-review", job: "job-2", wages: "4000" },
    record(full, { at: closes(end) }), record(full, { job: "job-2", at: closes(end) }), approved(["job-1", "job-2"]),
    { ...pay, payDate: "2026-12-21" }, tax, { kind: "opening-tax", job: "job-1" },
    { ...pay, client: "client-2", payDate: "2026-12-21" }, tax, { kind: "opening-tax", job: "job-2" },
    lock, { ...lock, client: "client-2" },
    { kind: "opening-correct", job: "job-1", wages: "184400", mode: replay },
    record(full, { end: week2, at: closes(week2) }), { ...approved(), end: week2 }, { ...pay, end: week2, payDate: "2026-12-28" }, tax,
    { kind: "opening-tax", job: "job-1" }, { ...lock, end: week2 },
    { kind: "register", period: "quarter", end: "2026-12-31" }, { kind: "register", period: "year", end: "2026-12-31" },
  ], { employers: cedar, start: "2026-12-07T11:00:00Z" }),
  "workforce": base([jobAt("PA", "20", "30"), { ...jobAt("PA", "20", "30", 2), worker: "sam" }, { ...jobAt("PA", "40", "60", 3), worker: "lee" }], [
    { kind: "i9", job: "job-1" }, { kind: "i9-copy", job: "job-1" },
    record(full), record(weekdays([4, 4]), { job: "job-2" }), record(full, { job: "job-3" }), approved(["job-1", "job-2", "job-3"]),
    { ...pay, payDate: "2026-12-21" }, tax, lock,
    { kind: "new-hire", from: "2026-10-01", through: "2026-10-31", state: "PA" }, { kind: "eeo", end },
    { kind: "injury", job: "job-1", day: "2026-12-16", mode: replay },
    record(full, { end: week2, at: closes(week2) }), { ...approved(), end: week2 }, { ...pay, end: week2, payDate: "2026-12-28" }, tax, { ...lock, end: week2 },
    { kind: "end-early", job: "job-1", cause: "quit", mode: replay },
    { kind: "unemployment", job: "job-1", from: "2026-10-01", through: "2026-12-27", mode: replay },
    { kind: "unemployment", job: "job-1", from: "2026-10-01", through: "2026-12-31", mode: replay },
  ], { employers: cedar, workers: [{ id: "pat", employer: "firm" }, { id: "sam", employer: "firm" }, { id: "lee", employer: "firm", contractor: true }] }),
  "aca": base([jobAt("PA", "20", "30"), { ...jobAt("PA", "20", "30", 2), worker: "sam" }], [
    ...Array.from({ length: 10 }, (_, i) => addDay("2026-10-25", 7 * i)).flatMap((week): Act[] => [
      record(full, { end: week, at: closes(week) }), record(weekdays([8, 8, 8, 8, 6]), { end: week, job: "job-2", at: closes(week) }),
      { ...approved(["job-1", "job-2"]), end: week }]),
    { kind: "aca", month: "2027-02-01" },
  ], { employers: cedar, start: "2026-10-20T11:00:00Z", tenure: 35 }),
  "mocked-lanes": base([jobAt("PA", "20", "30")], [
    record(full), approved(), issue(), { ...receipt, amount: "200" }, { kind: "finance", invoice: "invoice" },
  ], { employers: cedar }),
} satisfies Record<string, Workload>);

/** The same firm, stopped at every point where money can move, for one kind of wrong caller. */
const trespass = (kind: "refuse-roles" | "refuse-workspace", after: Act[] = []): Workload => {
  const refuse = (ops: (typeof GUARDED)[number][], extra?: { client?: string; worker?: string; invoice?: string }): Act =>
    ({ kind, client: "client-1", end, worker: "pat", ops, ...extra });
  return base([jobAt("PA", "20", "30"), { ...jobAt("PA", "20", "30", 2), worker: "sam" }], [
    record(full), record(full, { job: "job-2" }), approved(["job-1", "job-2"]),
    refuse(["backoffice.issue_invoice", "backoffice.issue_paychecks", "backoffice.edit_payroll", "backoffice.adjust_sick_balance",
      "backoffice.pay_run", "backoffice.unemployment_claims", "backoffice.set_paycheck_hold"]),
    issue(), refuse(["backoffice.issue_invoice#receipt", "backoffice.issue_invoice#writeoff", "backoffice.invoice_pdf",
      "backoffice.preview_invoice_credit"], { invoice: "invoice" }),
    { ...pay, payDate: "2026-12-23" }, { ...pay, client: "client-2", payDate: "2026-12-21" }, tax,
    refuse(["backoffice.lock_paychecks", "backoffice.discard_paycheck"]),
    { ...lock, ach: true }, { ...lock, client: "client-2" },
    { kind: "ach", client: "client-1", end, payDate: "2026-12-23", prepared: "2026-12-21" },
    refuse(["backoffice.void_paycheck", "backoffice.download_ach", "backoffice.mark_ach_sent", "backoffice.give_back_deduction",
      "backoffice.pay_register", "backoffice.tax_owed", "backoffice.hours", "backoffice.pay_stub",
      // Another workspace asks these in guards-reports, where the firm has sick leave and the days they cover are over.
      ...(kind === "refuse-roles" ? ["backoffice.sick_leave", "backoffice.download_accounting", "backoffice.sales_tax"] as const : [])]),
    { kind: "ach", client: "client-1", end, payDate: "2026-12-23", prepared: "2026-12-21", sent: true }, refuse(["backoffice.reverse_payment"]),
    refuse(["backoffice.mark_paycheck_paid_by_check"], { client: "client-2", worker: "sam" }),
    { kind: "paper-check", client: "client-2", end, worker: "sam", number: "501" },
    refuse(["backoffice.print_paychecks"], { client: "client-2", worker: "sam" }),
    record(weekdays([8, 8, 8, 8, 4]), { job: "job-2", at: noon("2026-12-22") }), approved(["job-2"]),
    refuse(["backoffice.resolve_overpayment"], { client: "client-2", worker: "sam" }),
    // The firm's own admin can still make the same presses, and the books show only theirs.
    { kind: "recover", client: "client-2", end, worker: "sam", choice: "waive" },
    { kind: "give-back", client: "client-1", end, worker: "pat", amount: "30" }, ...after, book,
  ], { employers: cedar, workers: [{ id: "pat", employer: "firm", deduction: { installment: "100" }, bank: { account: "0001111" } }, { id: "sam", employer: "firm" }] });
};
const STATES = [["CA", [10, 8, 8, 8, 8]], ["NY", [9, 9, 9, 9, 9]], ["CO", [13, 13, 13]], ["NV", [10, 4, 12, 12, 6]], ["AK", [10, 8, 8, 8, 8]],
  ["PA", [9, 9, 9, 9, 9]], ["TX", [9, 9, 9, 9, 9]], ["WA", [9, 9, 9, 9, 9]]] as const;
const nationwide = STATES.map(([state], i): Job => ({ ...jobAt(state, state === "NV" ? "16" : "25", state === "NV" ? "32" : "50", i + 1),
  client: "client-1", worker: `worker-${state.toLowerCase()}` }));
const everyone = nationwide.map((j) => j.id);
const firstWeek = STATES.map(([, hours], i) => record(weekdays([...hours]), { job: `job-${i + 1}` }));
Object.assign(golden, {
  "guards-roles": trespass("refuse-roles"),
  "guards-workspace": trespass("refuse-workspace", [{ kind: "refuse-links", invoice: "invoice", other: "client-2", job: "job-1", stranger: "job-2" }]),
  "guards-states": base([jobAt("PA", "20", "30"), { ...jobAt("PA", "40", "100", 2), worker: "sam", vendor: "vendor" }], [
    { kind: "reject-hours", job: "job-1", end, hours: "-8", at: open }, { kind: "refuse-state", what: "unrecorded-hours", job: "job-1", end },
    record(full), record(full, { job: "job-2" }), approved(["job-1", "job-2"]),
    { ...issue(), as: "stale", mode: "stale", expect: "conflict" }, issue(), { kind: "bill", client: "client-2", end, as: "theirs" },
    { kind: "refuse-state", what: "credit-too-much", invoice: "invoice" }, { kind: "refuse-state", what: "writeoff-too-much", invoice: "invoice" },
    { kind: "refuse-state", what: "issue-stale", client: "client-1", end }, { ...pay, payDate: "2026-12-21" }, tax,
    { kind: "refuse-state", what: "lock-stale", client: "client-1", end }, lock,
    { kind: "refuse-state", what: "discard-locked", client: "client-1", end, worker: "pat" }, { kind: "void", client: "client-1", end, worker: "pat" },
    { kind: "refuse-state", what: "void-again", client: "client-1", end, worker: "pat" }, { kind: "refuse-state", what: "lock-again", client: "client-1", end, worker: "pat" },
    { ...pay, payDate: "2026-12-21" }, tax, lock, { kind: "paper-check", client: "client-1", end, worker: "pat", number: "601" },
    { kind: "refuse-state", what: "paid-again", client: "client-1", end, worker: "pat" },
    receipt, reverse, { kind: "refuse-state", what: "receipt-again", receipt: "check" },
    { kind: "receipt", client: "client-1", as: "deposit", amount: "50" }, { kind: "refuse-state", what: "refund-too-much", client: "client-1" },
    { kind: "vendor", company: "vendor", invoice: "theirs", end, issue: true }, { kind: "receipt", client: "client-2", as: "paid", invoice: "theirs", amount: "4000" },
    { kind: "vendor", company: "vendor", invoice: "theirs", end, pay: true }, { kind: "refuse-state", what: "vendor-again", client: "vendor", end }, book,
  ], { clients: [{ id: "client-1" }, { id: "client-2" }, { id: "vendor", vendorTerms: 7 }] }),
  "guards-weekly": base(nationwide, [
    ...firstWeek, approved(everyone), issue(), { ...pay, payDate: "2026-12-21" }, tax, lock, { kind: "register", end: "2026-12-31", period: "year" }, book,
  ]),
  "guards-biweekly": base(nationwide, [
    ...firstWeek, approved(everyone),
    ...nationwide.map((j) => record(full, { job: j.id, end: week2, at: closes(week2) })), { ...approved(everyone), end: week2 },
    { ...pay, end: week2, payDate: "2026-12-28" }, tax, { ...lock, end: week2 }, { kind: "register", end: "2026-12-31", period: "year" },
  ], { biweeklyAnchor: week2 }),
  "guards-reports": base([jobAt("CA", "20", "30"), { ...jobAt("PA", "40", "100", 2), worker: "sam", vendor: "vendor" }], [
    record(full), record(full, { job: "job-2" }), approved(["job-1", "job-2"]), issue(), { kind: "bill", client: "client-2", end, as: "theirs" },
    { kind: "vendor", company: "vendor", invoice: "theirs", end, issue: true }, { ...pay, payDate: "2026-12-21" }, tax, lock,
    { kind: "refuse-workspace", client: "client-1", end, worker: "pat", at: noon("2026-12-23"), ops: ["backoffice.pay_register", "backoffice.tax_owed",
      "backoffice.invoices", "backoffice.vendor_bills", "backoffice.sales_tax", "backoffice.export_accounting", "backoffice.download_accounting",
      "backoffice.invoice_aging", "backoffice.sick_leave", "backoffice.pay_run", "backoffice.hours", "backoffice.unemployment_claims"] },
  ], { employers: cedar, clients: [{ id: "client-1", tax: "6" }, { id: "client-2" }, { id: "vendor", vendorTerms: 7 }], zone: "America/Los_Angeles", tenure: 120,
    workers: [{ id: "pat", employer: "firm", sick: { place: "CA", opening: "7" } }, { id: "sam", employer: "firm" }] }),
  "guards-frequency": base([jobAt("PA", "20", "30")], [{ kind: "refuse-frequency", anchor: week2 }]),
} satisfies Record<string, Workload>);

const realDates = () => {
  const now = new Date();
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
  const end = addDay(day, -(new Date(day).getUTCDay() || 7));
  return { now, day, end };
};

function race(): Workload {
  const { now, end } = realDates();
  return base([jobAt("PA", "20", "30")], [
    { kind: "record", job: "job-1", end, days: full, mode: "replay" },
    { kind: "record", job: "job-1", end, days: nine, mode: "stale", expect: "conflict" },
    { kind: "approve", end, jobs: ["job-1"], mode: "double" },
    { kind: "bill", client: "client-1", end, as: "invoice", mode: "barrier" },
    { kind: "pay", client: "client-1", end, mode: "barrier" },
  ], { start: now.toISOString(), unshifted: true });
}

/** Xorshift32. Each fixture makes its own stream, independent of shard order or preceding cases. */
function chaos(seed: number, count: number, weeks: number, unshifted: boolean): Workload {
  let state32 = seed || 0x6d2b79f5;
  const roll = (n: number) => {
    state32 ^= state32 << 13; state32 ^= state32 >>> 17; state32 ^= state32 << 5;
    return (state32 >>> 0) % n;
  };
  const sites = ["PA", "CA", "CO", "AK", "NV", "OH", "KY", "NY"] as const;
  const actual = realDates();
  const monday = unshifted ? addDay(actual.end, 1 - 7 * weeks) :
    ["2026-12-21", "2026-12-21", "2027-03-08", "2026-10-26"][seed % 4]!;
  const dates = Array.from({ length: weeks }, (_, i) => addDay(monday, i * 7 + 6));
  const people = Array.from({ length: count }, (_, i) => `worker-${i + 1}`);
  const jobs = people.flatMap((worker, i): Job[] => {
    const state = sites[i % sites.length]!;
    if (i === 7) return [{ id: `${worker}-a`, client: "client-v", worker, state: "PA",
      pay: "40", bill: "100", vendor: "vendor" }];
    if (i === 14) return [{ id: `${worker}-a`, client: "client-bank", worker, state: "PA",
      pay: "20", bill: "35" }];
    const rate = state === "NV" ? "17" : String(20 + roll(20));
    const cost = String(Number(rate) + 4 + roll(15));
    return [
      { id: `${worker}-a`, client: "client-1", worker, state, pay: rate, bill: "50",
        ...(i === 11 ? { certified: true } : {}),
        ...(i % 4 === 0 ? { shiftPay: "2", shiftBill: "3" } : {}) },
      ...(i % 3 === 0 ? [{ id: `${worker}-b`, client: "client-2", worker, state, pay: cost, bill: "60" }] : []),
    ];
  });
  const acts: Act[] = [];
  const vendor = jobs.some((j) => j.vendor);
  const bank = jobs.find((j) => j.client === "client-bank");
  const multi = new Set(jobs.filter(({ id }) => id.endsWith("-b")).map(({ worker }) => worker));
  const regularClients = [...new Set(jobs.filter((j) => !j.vendor).map((j) => j.client))].filter((id) => id !== "client-2");
  const clientIds = [...new Set(jobs.map(({ client }) => client))];
  acts.push({ kind: "move-site", job: "worker-1-a", from: addDay(monday, 2), state: "OH" });
  for (const [i, end] of dates.entries()) {
    const at = unshifted ? undefined : noon(addDay(end, 1));
    if (i === 0) {
      acts.push(...["-1", "99999999999999", "0.1234567"].map((hours): Act =>
        ({ kind: "reject-hours", job: "worker-1-a", end, at, hours })));
      acts.push({ kind: "record", job: "worker-1-a", end, days: weekdays([]), mode: replay });
    }
    for (const j of jobs) {
      const two = multi.has(j.worker);
      const other = j.id.endsWith("-b");
      const days = i === 3 && j.id === "worker-10-a" ? weekdays([8, 8, 8, 8, 4.25]) :
        j.vendor || j === bank ? full : other ? ["0", "0", "0", "0", "0", "8", "5"] :
        j.state === "CA" ? (i % 2 === 0 && !two ? weekdays([6, 6, 6, 6, 6, 6, 9]) : weekdays([10, 8, 8, 8, 8])) :
          j.state === "CO" && !two ? weekdays([13, 13, 13]) :
          j.state === "NV" && !two ? weekdays([10, 4, 12, 12, 6]) : weekdays([8, 8, 8, 8, two ? 4 : 8 + roll(4)]);
      acts.push({ kind: "record", at, job: j.id, end, days, shifts: !!j.shiftPay,
        ...(j.state === "PA" && !j.vendor && j !== bank && roll(3) === 0 ? { bonus: String(35 + roll(120)) } : {}),
        ...(roll(5) === 0 ? { mode: replay } : {}) });
    }
    if (i === 0) acts.push({
      kind: "record", job: "worker-1-a", end, days: nine, mode: "stale", expect: "conflict",
    });
    const approvals = jobs.map(({ id }) => id);
    if (i % 2 === 1) approvals.reverse();
    acts.push({ kind: "approve", end, jobs: approvals, mode: i === 0 ? "double" : "replay" });
    for (const c of clientIds) {
      if (c === "client-1" && i === 0)
        acts.push({ kind: "bill", client: c, end, as: "stale-invoice", mode: "stale", expect: "conflict" });
      acts.push({ kind: "bill", client: c, end, as: `${c}-${i}`, mode: unshifted && i === 0 ? "barrier" : replay });
    }
    acts.push({ kind: "pay", client: "client-1", end, mode: unshifted && i === 0 ? "barrier" : replay }, tax,
      { kind: "lock", client: "client-1", end, mode: replay });
    if (i === 0 && count > 11) acts.push({ kind: "certified", job: "worker-12-a", end });
    if (i === 0 && bank) {
      const prepared = unshifted ? actual.day : addDay(end, 1), payDate = addDay(prepared, 2);
      const client = bank.client;
      acts.push(
        { kind: "rate", job: bank.id, from: addDay(end, -4), pay: "24", bill: "40", end, reprice: true, mode: replay },
        { kind: "bill", client, end, as: "bank-rate-reissue", mode: replay },
        { kind: "pay", client, end, payDate }, tax, { kind: "lock", client, end },
        { kind: "void", client, end, worker: bank.worker, mode: replay },
        { kind: "pay", client, end, payDate }, tax, { kind: "lock", client, end, ach: true, mode: replay },
        { kind: "ach", client, end, prepared, payDate, returned: true },
        { kind: "rate", job: bank.id, from: unshifted ? addDay(actual.day, 2) : addDay(end, 3), pay: "28", bill: "46", mode: replay },
      );
    } else if (bank && regularClients.includes(bank.client)) {
      acts.push({ kind: "pay", client: bank.client, end, mode: replay }, tax, { kind: "lock", client: bank.client, end });
    }
    acts.push({ ...receipt, at: undefined, invoice: `client-1-${i}`, as: `receipt-${i}`, amount: "100", msp: i % 2 ? "3" : undefined });
    if (i % 2 === 0) acts.push({ ...reverse, receipt: `receipt-${i}` });
    if (i > 0) {
      acts.push({ kind: "credit", invoice: `client-1-${i}`, as: `credit-${i}`, amount: "15",
        ...(i === 1 ? { job: "worker-1-a" } : {}) });
      acts.push({
        kind: "receipt", client: "client-1", as: `split-${i}`, amount: "71", mode: replay,
        allocations: [{ invoice: `client-1-${i - 1}`, amount: "31" }, { invoice: `client-1-${i}`, amount: "40", msp: "1" }],
      });
    }
    if (i === 0 && vendor) acts.push(
      { kind: "vendor", company: "vendor", invoice: "client-v-0", end, issue: true },
      { ...receipt, at: undefined, invoice: "client-v-0", as: "vendor-client-receipt", client: "client-v", amount: "3850", msp: "150" },
      { kind: "vendor", company: "vendor", invoice: "client-v-0", end },
      { ...reverse, receipt: "vendor-client-receipt" }, { kind: "vendor", company: "vendor", invoice: "client-v-0", end },
      { kind: "receipt", client: "client-v", invoice: "client-v-0", as: "vendor-partial", amount: "3950" },
      { kind: "writeoff", invoice: "client-v-0", amount: "50" },
      { kind: "vendor", company: "vendor", invoice: "client-v-0", end },
    );
    if (i === 2 || (i === 1 && dates.length === 2)) {
      const older = dates[1]!;
      acts.push(
        { kind: "record", job: "worker-1-a", end: older, days: weekdays([8, 8, 8, 8, 7]), shifts: true, mode: replay },
        { kind: "approve", end: older, jobs: ["worker-1-a"], mode: "double" },
        { kind: "bill", client: "client-1", end: older, as: "locked-correction", mode: replay },
        { kind: "pay", client: "client-1", end: older, mode: replay }, tax, { kind: "lock", client: "client-1", end: older },
      );
    }
    if (!unshifted) {
      const through = addDay(end, 1);
      acts.push({ kind: "export", at: noon(addDay(through, 1)), from: i ? addDay(through, -6) : monday, through });
    }
    if (i === weeks - 1) acts.push({ kind: "register", end: unshifted ? actual.day : addDay(end, 4), period: "year" });
  }
  return base(jobs, acts, {
    seed, start: unshifted ? actual.now.toISOString() : `${addDay(monday, -1)}T23:58:00Z`,
    ...(unshifted ? { unshifted: true as const } : {}),
    workers: people.map((id) => ({
      id, employer: "firm",
      ...(id === bank?.worker ? { bank: { account: "0001111", split: "200" } } : {}),
    })),
    clients: [
      ...[...new Set(jobs.map((j) => j.client))].map((id) =>
        id === "client-bank" ? { id, tax: "6", paServiceFee: true } :
          id === "client-2" ? { id, tax: "6" } : { id }),
      ...(vendor ? [{ id: "vendor", vendorTerms: 7 }] : []),
    ],
  });
}

function scale(seed: number, count: number, weeks: number): Workload {
  const { now, end, day } = realDates();
  const jobs = Array.from({ length: count }, (_, i): Job => ({
    id: `job-${i + 1}`, worker: `worker-${i + 1}`, client: `client-${1 + Math.floor(i / 500)}`,
    state: i % 5 === 0 ? "NY" : "PA", pay: String(20 + i % 19), bill: "60",
  }));
  const clients = [...new Set(jobs.map((j) => j.client))];
  const acts: Act[] = [];
  for (let n = weeks - 1; n >= 0; n--) {
    const workweek = addDay(end, -7 * n);
    acts.push(...jobs.map((j): Act => ({ kind: "record", end: workweek, job: j.id, days: nine, mode: replay })));
    acts.push({ kind: "approve", end: workweek, jobs: jobs.map(({ id }) => id), mode: "double" });
    for (const client of clients) acts.push(
      { kind: "bill", end: workweek, client, as: `${client}-${n}`, mode: replay },
      { kind: "pay", end: workweek, client, payDate: day, mode: replay },
    );
    acts.push(tax);
    for (const client of clients) acts.push({ kind: "lock", end: workweek, client, mode: replay });
  }
  return base(jobs, acts, { seed, start: now.toISOString(), unshifted: true });
}

/** One roster, one firm database and one monotone clock; no restarted golden cases. */
function quarter(seed: number): Workload {
  const monday = "2026-09-28", start = noon(monday);
  const employers = ["cedar", "birch", "maple"].map((id, i) => ({ id, name: `${id} Staffing`, fein: `12-345678${i}` }));
  const workers = Array.from({ length: 42 }, (_, i): Workload["workers"][number] => ({
    id: `worker-${i + 1}`, employer: employers[i % 3]!.id,
    ...(i === 1 ? { bank: { account: "0001111", split: "200" },
      deduction: { installment: "50", annual: "125" } } : {}),
    ...(i === 2 ? { deduction: { installment: "100", cap: "250" } } : {}),
    ...(i === 6 ? { contractor: true } : {}),
    ...(i === 9 ? { deduction: { installment: "25" } } : {}),
    ...(i === 15 ? { sick: { place: "CA", opening: "3" } } : {}),
  }));
  const states = ["PA", "PA", "PA", "CA", "CO", "AK", "NY", "NV", "PA", "OH", "CA", "KY"] as const;
  const jobs = workers.map(({ id: worker }, i): Job => ({
    id: `${worker}-a`, worker,
    client: i === 0 ? "service" : i === 1 ? "bank" : i === 40 ? "cash-clock" : i === 41 ? "terms" :
      ["office", "field", "trade"][i % 3]!,
    state: states[i % states.length]!,
    pay: i === 0 ? "28" : i >= 40 ? "40" : i === 7 ? "16" : i === 8 ? "1000" : i === 9 ? "300" :
      i === 10 ? "1200" : String(20 + (i + seed) % 12),
    bill: i === 0 ? "40" : i >= 40 ? "100" : i >= 8 && i <= 10 ? "450" : "60",
    ...(i === 40 ? { vendor: "cash-vendor", state: "PA" } : i === 41 ? { vendor: "term-vendor", state: "PA" } : {}),
    ...(i === 8 ? { unit: "week" } : i === 9 ? { unit: "day" } : i === 10 ? { unit: "week", exempt: true } : {}),
    ...(i === 2 ? { shiftPay: "2", shiftBill: "3", allowance: "45" } : {}),
    ...(i === 11 ? { state: "PA", certified: true } : {}),
  }));
  const blended = jobs[2]!;
  jobs.push({ id: "worker-3-b", worker: blended.worker, state: "PA", client: "office", pay: "36", bill: "68" });
  const payroll = ["trade", "office", "field", "service", "bank"];
  const clients: Workload["clients"] = [
    { id: "service", tax: "6", paServiceFee: true }, { id: "bank" },
    { id: "office", tax: "6" }, { id: "field", split: true }, { id: "trade" },
    { id: "cash-clock" }, { id: "terms" }, { id: "cash-vendor", vendorTerms: 7 },
    { id: "term-vendor", vendorTerms: 15, fixedVendorTerms: true },
  ];
  const acts: Act[] = [
    { kind: "i9", job: "worker-1-a" },
    { kind: "opening", job: "worker-31-a", day: "2026-09-27" },
    { kind: "move-site", job: "worker-3-a", from: addDay(monday, 2), state: "OH", mode: replay },
  ];
  let since = monday;
  for (let week = 0; week < 14; week++) {
    const end = addDay(monday, week * 7 + 6), close = addDay(end, 1), at = noon(close);
    if (week === 4) acts.push({
      kind: "punch", job: "worker-13-a", day: end, end, hours: 3, live: true, at: `${end}T05:00:00Z`,
    });
    if (week === 6) acts.push({ kind: "call-off", job: "worker-13-a", day: end, at: `${end}T14:00:00Z` });
    if (week === 2) acts.push({
      kind: "rate", job: "worker-2-a", from: addDay(end, 3), pay: "29", bill: "65", at, mode: replay,
    });
    for (const [i, j] of jobs.entries()) {
      if (week === 4 && i === 12) continue;
      if (week === 2 && i === 3) {
        acts.push({ kind: "punch", job: j.id, day: end, end, hours: 8, at, missedMeal: true, mode: replay });
        continue;
      }
      const leave = i === 18 && week === 5 ? { date: end, hours: "2", origin: "prenatal" as const } :
        i === 15 && week === 13 ? { date: end, hours: "2", origin: "sick" as const } : undefined;
      const days = i === 16 && (week === 4 || week === 5) ? weekdays([0.5]) :
        i === 24 && (week === 8 || week === 9) ? weekdays([10, 10, 10, 10, 10]) :
        leave && j.state === "CA" ? full : i === 0 ? weekdays([5, 5, 5, 5, 5]) : i === 2 ? weekdays([8, 8, 8, 8, 4]) :
        i === 42 ? weekdays([0, 0, 0, 0, 0, 8, 5]) : j.vendor ? full : j.unit === "day" || i === 8 ? weekdays([10, 10, 10, 10, 10]) :
          i === 11 ? weekdays([8, 8, 8, 8, 8, 2]) : j.state === "CA" && !j.exempt ? weekdays([13, 6, 6, 6, 6, 3, 9]) :
            j.state === "CO" ? weekdays([13, 13, 13]) : j.state === "AK" ? weekdays([10, 8, 8, 8, 8]) :
              j.state === "NV" && j.pay === "16" ? weekdays([10, 4, 12, 12, 6]) : full;
      if (i === 0 && week === 0) {
        acts.push({ kind: "csv-hours", job: j.id, end, at, days, mode: replay },
          { kind: "question", job: j.id, end, mode: replay },
          { kind: "record", job: j.id, end, days: weekdays([5, 5, 5, 5, 6]), mode: replay });
      } else acts.push({ kind: "record", job: j.id, end, at, days, shifts: !!j.shiftPay,
        ...(i === 42 && week % 3 === 0 ? { bonus: "40" } : {}),
        ...(i === 24 && week === 9 ? { bonus: "200", bonusFrom: addDay(end, -13) } : {}),
        ...(i === 29 && week === 3 ? { reimburse: { expense: "30", mileage: "20", perDiem: "15" } } : {}),
        ...(leave ? { leave } : {}),
        ...(i % 7 === 0 ? { mode: replay } : {}) });
    }
    if (week === 0) acts.push({ kind: "attendance", job: "worker-13-a", day: end, remove: true });
    acts.push({ kind: "approve", end, portal: "service", ...(week > 0 && { all: true }), jobs: ["worker-1-a"], mode: replay },
      { kind: "approve", end, jobs: jobs.filter((j) => j.client !== "service").map(({ id }) => id), mode: replay });
    if (week === 2) acts.push({ kind: "meal", job: "worker-4-a", end, day: end, mode: replay });
    for (const { id: client, vendorTerms } of clients) if (vendorTerms === undefined)
      acts.push({ kind: "bill", client, end, as: `${client}-${week}`, mode: replay });
    if (week === 0) {
      acts.push({ kind: "credit", invoice: "service-0", amount: "150", as: "concession", mode: replay },
        { kind: "record", job: "worker-1-a", end, days: weekdays([5, 5, 5, 5, 4]), mode: replay },
        { kind: "approve", end, jobs: ["worker-1-a"], mode: replay },
        { kind: "bill", client: "service", end, as: "service-corrected", mode: replay },
        { kind: "rate", job: "worker-27-a", from: addDay(end, -4), pay: jobs[26]!.pay, bill: "62", end, reprice: true, mode: replay },
        { kind: "bill", client: "trade", end, as: "trade-rate-reissue", mode: replay },
        { kind: "vendor", company: "cash-vendor", invoice: "cash-clock-0", end, issue: true, mode: replay },
        { kind: "receipt", client: "cash-clock", as: "cash-trigger", invoice: "cash-clock-0", amount: "3850", msp: "150" },
        { kind: "vendor", company: "cash-vendor", invoice: "cash-clock-0", end },
        { kind: "undo-receipt", receipt: "cash-trigger" },
        { kind: "vendor", company: "cash-vendor", invoice: "cash-clock-0", end },
        { kind: "vendor", company: "term-vendor", invoice: "terms-0", end, issue: true },
        { kind: "fee", client: "bank", worker: "worker-2", amount: "600", as: "retained-search", mode: replay },
        { kind: "fee", client: "bank", worker: "worker-5", amount: "900", as: "direct-hire", terms: "direct", mode: replay });
    }
    if (week === 1) acts.push(
      { kind: "receipt", client: "terms", as: "oldest", amount: "4022.72", oldest: true, mode: replay,
        allocations: [{ invoice: "terms-0", amount: "4000" }, { invoice: "terms-1", amount: "22.72" }] },
      { kind: "receipt", client: "bank", as: "remit", amount: "71", mode: replay,
        allocations: [{ invoice: "bank-0", amount: "31" }, { invoice: "bank-1", amount: "40", msp: "1" }] },
      { kind: "receipt", client: "bank", as: "settle-bank", amount: "2309", invoice: "bank-1" },
      { kind: "writeoff", invoice: "bank-1", amount: "50" },
      { kind: "receipt", client: "service", as: "deposit", amount: "150", employer: "maple" },
      { kind: "refund", client: "service", amount: "75", employer: "maple" },
    );
    if (week === 2 || week === 6 || week === 10) {
      const old = addDay(end, -7);
      acts.push({ kind: "record", job: "worker-1-a", end: old, days: weekdays([5, 5, 5, 5, 4]), mode: replay },
        { kind: "approve", end: old, jobs: ["worker-1-a"], mode: replay },
        { kind: "bill", client: "service", end: old, as: `recovery-bill-${week}`, mode: replay },
        { kind: "recover", client: "service", worker: "worker-1", end: old, mode: replay,
          ...(week === 2 ? { limit: "20" } : { choice: week === 6 ? "outside" : "waive" }) });
    }
    if (week === 3) acts.push({ kind: "vendor", company: "term-vendor", invoice: "terms-0",
      end: addDay(end, -21), pay: true, mode: replay });
    if (week === 9) acts.push({ kind: "i9", job: "worker-1-a", reverify: true });
    if (week === 11) acts.push({ kind: "w4", job: "worker-1-a" },
      { kind: "sick-adjust", worker: "worker-16", day: end, hours: "1", mode: replay });
    if (week % 2 === 1) {
      const payDate = addDay(close, 2);
      for (const client of payroll) acts.push({ kind: "pay", client, end, payDate, mode: replay });
      if (week === 1 || week === 5) acts.push(
        { kind: "redate", client: "service", end, worker: "worker-1", payDate: addDay(payDate, 1), mode: replay },
        { kind: "discard", client: "service", end, worker: "worker-1", mode: replay },
        { kind: "pay", client: "service", end, payDate, mode: replay },
      );
      acts.push(tax);
      if (week === 5) acts.push({ kind: "discard", client: "field", end, worker: "worker-17", mode: replay });
      for (const client of payroll) acts.push({ kind: "lock", client, end, ach: client === "bank" && week <= 7, mode: replay });
      if (week === 1 || week === 3 || week === 7) acts.push({
        kind: "ach", client: "bank", end, prepared: close, payDate,
        ...(week === 1 ? { prenote: true } : week === 3 ? { voidFile: true } : { returned: true }),
      });
      if (week === 1) acts.push({ kind: "paper-check", client: "service", end, worker: "worker-1", number: "401",
        positivePay: true, mode: replay }, { kind: "certified", job: "worker-12-a", end },
        { kind: "wc", job: "worker-12-a", end }, { kind: "review-week", day: close, end, worker: "worker-1", client: "terms" });
      if (week === 1) acts.push({ kind: "give-back", client: "office", end, worker: "worker-10", amount: "10", mode: replay });
      if (week === 3 || week === 5 || week === 9) acts.push({
        kind: "paper-check", client: "service", end, worker: "worker-1", number: `${402 + week}`, mode: replay,
      });
    }
    acts.push({ kind: "aging", day: close }, { kind: "register", end: close, period: "year" },
      { kind: "export", from: since, through: close, at: noon(addDay(close, 1)) });
    since = addDay(close, 1);
    if (week === 12) acts.push(
      { kind: "export", from: "2026-10-01", through: "2026-12-31", at: noon("2027-01-01") },
      { kind: "register", end: "2026-12-31", period: "quarter" },
      { kind: "register", end: "2026-12-31", period: "year" },
      { kind: "report", of: "tax-owed", from: "2026-10-01", through: "2026-12-31" },
      { kind: "report", of: "sales-tax", from: "2026-10-01", through: "2026-12-31" },
      { kind: "report", of: "download-accounting", from: "2026-10-01", through: "2026-12-31" },
      { kind: "report", of: "unbilled", client: "trade" },
    );
  }
  acts.push({ kind: "w4", job: "worker-1-a", replacement: true, at: noon("2027-01-06") },
    { kind: "separate", job: "worker-13-a", day: "2027-01-06" },
    { kind: "unemployment", job: "worker-13-a", from: "2026-07-01", through: "2026-12-31" },
    { kind: "report", of: "stubs", job: "worker-10-a" },
    { kind: "void", client: "service", worker: "worker-1", end: "2026-12-20", mode: replay },
    { kind: "register", end: "2026-12-31", period: "year" },
    { kind: "pay", client: "service", end: "2026-12-20", payDate: "2027-01-07", mode: replay },
    tax, { kind: "lock", client: "service", end: "2026-12-20" },
    { kind: "register", end: "2027-12-31", period: "year" },
    { kind: "export", from: "2027-01-01", through: "2027-01-06", at: noon("2027-01-07") });
  return base(jobs, acts, { start, seed, workers, employers, clients, nativeOnboarding: true, biweeklyAnchor: "2027-01-03" });
}

function achLimit(): Workload {
  const jobs = Array.from({ length: 37 }, (_, i) => ({ ...jobAt("PA", "20", "30", i + 1), worker: `worker-${i + 1}` }));
  const last = jobs.at(-1)!;
  return base(jobs, [
    ...jobs.map((j) => record(full, { job: j.id })),
    approved(jobs.map((j) => j.id)),
    ...jobs.map((j): Act => ({ kind: "pay", client: j.client, end, payDate: "2026-12-23" })),
    tax,
    ...jobs.map((j): Act => ({ kind: "lock", client: j.client, end, ach: true,
      ...(j === last && { expect: "ach_file_id_exhausted" }) })),
    { kind: "lock", client: last.client, end, mode: replay },
    { kind: "paper-check", client: last.client, end, worker: last.worker, number: "437", mode: replay },
  ], { workers: jobs.map((j, i) => ({ id: j.worker, employer: "firm", bank: { account: `000${1100 + i}` } })) });
}

const probe = (what: (typeof PROBES)[number], extra?: Partial<Extract<Act, { kind: "attack" }>>): Act => ({ kind: "attack", what, ...extra });
const billed = (days = full): Act[] => [record(days), approved(), issue()];
const hundred = jobAt("PA", "20", "25"), four = weekdays([4]), later = (d: string): Pick<Act, "at"> => ({ at: noon(d) });
const feeOf = (amount: string, as: string): Act => ({ kind: "fee", client: "client-1", worker: "pat", amount, as, terms: "direct" });
const live = (jobs: Job[], make: (end: string) => Act[], extra?: Partial<Workload>): Workload => {
  const { now, end } = realDates();
  return base(jobs, make(end), { start: now.toISOString(), unshifted: true, ...extra });
};
const californiaBonus = (production?: true): Workload => base([jobAt("CA", "40", "60")], [
  record(weekdays([10, 8, 8, 8, 8]), { bonus: production ? "84" : "80", production }), approved(), pay, tax,
], { zone: "America/Los_Angeles" });

/** The audited real-world attacks. Numbers follow the brief; a suffix marks a second angle on the same attack. */
const attacks = (): Record<string, Workload> => ({
  "attack-01-correct-paid": base([jobAt("PA", "20", "30")], [
    ...billed(), { ...receipt, amount: "1200" }, probe("correct-refused", { invoice: "invoice" }), reverse,
    probe("correct", { invoice: "invoice" }), probe("surfaces", { invoice: "invoice" }),
    record(weekdays([8, 8, 8, 8]), later("2026-12-24")), approved(), { ...issue(), as: "after" }, { ...book, at: noon("2026-12-26"), through: "2026-12-25" },
  ]),
  "attack-02-correct-credited": base([jobAt("PA", "20", "30")], [
    ...billed(), { kind: "credit", invoice: "invoice", as: "memo", amount: "150" }, probe("correct-refused", { invoice: "invoice" }),
    probe("surfaces", { invoice: "invoice" }), book,
  ]),
  "attack-03-writeoff-reads": base([jobAt("PA", "20", "30")], [
    ...billed(), { ...receipt, amount: "1150" }, probe("surfaces", { invoice: "invoice" }), { kind: "writeoff", invoice: "invoice", amount: "50", mode: replay },
    probe("surfaces", { invoice: "invoice" }), probe("pay-refused", { invoice: "invoice", amount: "50" }), { kind: "aging", day: "2026-12-23" }, book,
  ]),
  "attack-04-writeoff-race": live([jobAt("PA", "20", "30"), { ...jobAt("PA", "20", "30", 2), worker: "sam" }], (end) => [
    record(full, { end, at: undefined }), record(full, { end, at: undefined, job: "job-2" }), { ...approved(["job-1", "job-2"]), end },
    { ...issue(), end }, { ...issue(), end, client: "client-2", as: "other" },
    { ...receipt, at: undefined, amount: "1100" }, { ...receipt, at: undefined, as: "more", amount: "50" },
    probe("writeoff-refused", { invoice: "invoice", amount: "100" }),
    { ...receipt, at: undefined, client: "client-2", invoice: "other", as: "theirs", amount: "1150" },
    probe("writeoff-race", { invoices: ["invoice", "other"] }), probe("surfaces", { invoice: "invoice" }), probe("surfaces", { invoice: "other" }),
  ]),
  "attack-05-frozen-tax": base([jobAt("PA", "20", "30")], [
    ...billed(), probe("tax-settings", { invoice: "invoice", amount: "8" }),
    { kind: "credit", invoice: "invoice", as: "memo", amount: "100" }, { kind: "credit", invoice: "invoice", as: "memo-2", amount: "50" },
    probe("surfaces", { invoice: "invoice" }), book,
  ], { employers: cedar, clients: [{ id: "client-1", tax: "6" }] }),
  "attack-06-every-surface": base([1, 2, 3, 4, 5].map((n) => ({ ...jobAt("PA", "20.55", "31.15", n), worker: `worker-${n}` })), [
    ...[1, 2, 3, 4, 5].map((n) => record(nine, { job: `job-${n}` })), approved([1, 2, 3, 4, 5].map((n) => `job-${n}`)),
    probe("batch", { end }), book,
  ], { clients: [1, 2, 3, 4, 5].map((n) => ({ id: `client-${n}`, ...(n % 2 ? { tax: "7.25" } : {}) })) }),
  "attack-07-credit-cap": base([hundred], [
    ...billed(four), probe("previews-read-only", { invoice: "invoice", amount: "95" }), { kind: "credit", invoice: "invoice", as: "memo", amount: "95" },
    probe("previews-read-only", { invoice: "invoice", amount: "5" }), probe("credit-refused", { invoice: "invoice", amount: "10" }),
    probe("credit-refused", { invoice: "invoice", amount: "5.01" }), { kind: "credit", invoice: "invoice", as: "memo-2", amount: "5" },
    probe("credit-refused", { invoice: "invoice", amount: "0.01" }), probe("surfaces", { invoice: "invoice" }), book,
  ]),
  "attack-08-credit-injection": base([hundred, { ...jobAt("PA", "20", "25", 2), worker: "sam" }], [
    record(four), record(four, { job: "job-2" }), approved(["job-1", "job-2"]), issue(), { ...issue(), client: "client-2", as: "other" },
    probe("credit-bad-input", { invoices: ["invoice", "other"] }), probe("surfaces", { invoice: "invoice" }), probe("surfaces", { invoice: "other" }),
  ]),
  "attack-09-revised-after-credit": base([jobAt("PA", "20", "30")], [
    ...billed(), { kind: "credit", invoice: "invoice", as: "memo", amount: "150" }, record(four, later("2026-12-22")), approved(),
    { ...issue(), as: "revised" }, probe("over-credit", { invoice: "invoice" }), book,
  ], { clients: [{ id: "client-1", tax: "6" }] }),
  "attack-10-credit-rounding": base([jobAt("PA", "8", "10")], [
    ...billed(weekdays([1])), { kind: "credit", invoice: "invoice", as: "memo", amount: "5.25" }, { kind: "credit", invoice: "invoice", as: "memo-2", amount: "4.75" },
    probe("surfaces", { invoice: "invoice" }), book,
  ], { clients: [{ id: "client-1", tax: "2" }] }),
  "attack-11-refund-room": base([hundred], [
    ...billed(four), probe("refund-refused", { client: "client-1", amount: "10" }), probe("previews-read-only", { invoice: "invoice", amount: "100" }),
    { kind: "receipt", client: "client-1", as: "deposit", amount: "50" }, probe("refund-refused", { client: "client-1", amount: "50" }),
    probe("credit-rooms", { client: "client-1" }), { ...receipt, at: undefined, amount: "100" },
    probe("refund-refused", { client: "client-1", amount: "50.01" }), probe("credit-rooms", { client: "client-1" }),
    { kind: "refund", client: "client-1", amount: "50" }, probe("refund-refused", { client: "client-1", amount: "0.01" }), probe("credit-rooms", { client: "client-1" }), book,
  ]),
  "attack-12-float-trap": base([hundred], [
    { ...feeOf("8.45", "a"), at: open }, feeOf("90.72", "b"), feeOf("72.57", "c"),
    probe("payment-parity", { client: "client-1", invoices: ["a", "b", "c"], amount: "150" }),
    ...["a", "b", "c"].map((invoice) => probe("surfaces", { invoice })), book,
  ]),
  "attack-13-payment-replay": base([hundred], [
    { ...feeOf("60", "a"), at: open }, feeOf("40", "b"), probe("payment-idempotency", { client: "client-1", invoices: ["a", "b"] }),
    probe("surfaces", { invoice: "a" }), probe("surfaces", { invoice: "b" }), book,
  ]),
  "attack-14-undo-one-of-two": base([hundred], [
    { ...feeOf("10", "a"), at: open }, { ...receipt, invoice: "a", as: "four", amount: "4" }, { ...receipt, invoice: "a", as: "six", amount: "6" },
    probe("surfaces", { invoice: "a" }), { ...reverse, receipt: "four" }, probe("surfaces", { invoice: "a" }),
    { ...receipt, at: undefined, invoice: "a", as: "again", amount: "4" }, probe("surfaces", { invoice: "a" }), book,
  ]),
  "attack-15-credit-in-flight": live([hundred], (end) => [
    record(four, { end, at: undefined }), { ...approved(), end }, { ...issue(), end },
    { kind: "receipt", client: "client-1", as: "deposit", amount: "50" }, probe("credit-rooms", { client: "client-1" }),
    probe("credit-race", { invoice: "invoice", amount: "50" }), probe("credit-rooms", { client: "client-1" }), probe("surfaces", { invoice: "invoice" }),
  ]),
  "attack-16-split-return": base([jobAt("PA", "20", "30")], [
    record(full), approved(), { ...pay, payDate: "2026-12-23" }, tax, { ...lock, ach: true },
    { kind: "ach", client: "client-1", end, payDate: "2026-12-23", prepared: "2026-12-21", returned: true },
    probe("void-refused", { client: "client-1", end, worker: "pat" }),
    { kind: "paper-check", client: "client-1", end, worker: "pat", number: "701", mode: replay },
    { kind: "report", of: "payroll-clients", end }, book,
  ], { workers: [{ id: "pat", employer: "firm", bank: { account: "0001111", split: "227.25" } }] }),
  "attack-17-void-parity": base([jobAt("PA", "20", "30")], [
    ...paidWeek(end, full), { kind: "void", client: "client-1", end, worker: "pat", mode: replay },
    probe("void-parity", { job: "job-1", from: "2026-10-01", through: "2026-12-31", at: noon("2027-01-04") }),
  ], { employers: cedar }),
  "attack-17-void-next-quarter": base([jobAt("PA", "20", "30")], [
    ...paidWeek(end, full), { kind: "void", client: "client-1", end, worker: "pat", at: noon("2027-01-04"), mode: replay },
    probe("void-parity", { job: "job-1", from: "2026-10-01", through: "2026-12-31", at: noon("2027-01-06") }),
  ], { employers: cedar }),
  "attack-18-void-give-back": base([jobAt("PA", "20", "30")], [
    ...paidWeek(end, full), { kind: "give-back", client: "client-1", end, worker: "pat", amount: "30" },
    probe("void-refused", { client: "client-1", end, worker: "pat" }), ...paidWeek(week2, full),
    probe("void-refused", { client: "client-1", end, worker: "pat" }), { kind: "register", end: "2027-12-31", period: "year" },
  ], { workers: [{ id: "pat", employer: "firm", deduction: { installment: "100" } }] }),
  "attack-18-cancel-then-void": base([jobAt("PA", "20", "30")], [
    ...paidWeek(end, full), { kind: "give-back", client: "client-1", end, worker: "pat", amount: "30" },
    probe("give-back-cancel", { client: "client-1", end, worker: "pat" }), { kind: "void", client: "client-1", end, worker: "pat", mode: replay },
    pay, tax, lock, { kind: "register", end: "2026-12-31", period: "year" }, book,
  ], { workers: [{ id: "pat", employer: "firm", deduction: { installment: "100" } }] }),
  "attack-19-opening-twice": base([jobAt("PA", "20", "30")], [
    { kind: "opening", job: "job-1", day: week0, at: closes(week0) }, probe("opening-twice", { job: "job-1" }),
    ...paidWeek(end, full), ...paidWeek(week2, full), { kind: "opening-correct", job: "job-1", wages: "9500", mode: replay },
    { kind: "report", of: "stubs", job: "job-1" }, { kind: "register", period: "year", end: "2026-12-31" },
  ], { employers: cedar, start: "2026-12-07T11:00:00Z" }),
  "attack-20-wage-base": base([jobAt("PA", "20", "30")], [
    record(nine, { bonus: "90", reimburse: { expense: "30", mileage: "20", perDiem: "15" } }), approved(), { ...pay, payDate: "2026-12-23" }, tax,
    probe("wage-base", { client: "client-1", end, worker: "pat" }), { ...lock, ach: true },
    { kind: "ach", client: "client-1", end, payDate: "2026-12-23", prepared: "2026-12-21" }, book,
  ], { workers: [{ id: "pat", employer: "firm", bank: { account: "0001111" } }] }),
  "attack-20-ca-flat-bonus": californiaBonus(),
  "attack-20-ca-production-bonus": californiaBonus(true),
  "attack-21-zero-baseline": base([jobAt("PA", "20", "30")], [
    ...paidWeek(end, full), issue(), { kind: "paper-check", client: "client-1", end, worker: "pat", number: "801" },
    record(weekdays([]), later("2026-12-22")), approved(), { ...issue(), as: "emptied" }, { kind: "recover", client: "client-1", end, worker: "pat", choice: "outside" },
    record(weekdays([8, 8, 4]), later("2026-12-23")), approved(), { ...issue(), as: "refilled" }, probe("outside-refund", { client: "client-1", end, worker: "pat" }),
    { kind: "register", period: "year", end: "2026-12-31" }, { ...book, at: noon("2026-12-26"), through: "2026-12-25" },
  ]),
  "attack-21-redate-year": base([jobAt("PA", "20", "30")], [
    ...paidWeek(end, full), record(full, { end: week2, at: noon("2026-12-28") }), { ...approved(), end: week2 }, { ...pay, end: week2, payDate: "2026-12-31" }, tax,
    { kind: "redate", client: "client-1", end: week2, worker: "pat", payDate: "2027-01-04", mode: replay }, tax, { ...lock, end: week2 },
    { kind: "register", period: "year", end: "2026-12-31" }, { kind: "register", period: "year", end: "2027-12-31" }, { kind: "report", of: "stubs", job: "job-1" },
  ]),
  // Two more that the swarm found first, cut down by hand to a fixed setup.
  "attack-23-same-day-overtime": base(Array.from({ length: 8 }, (_, i) => ["day", "lead"].map((role): Job =>
    ({ id: `${role}-${i + 1}`, client: `client-${i + 1}`, worker: `worker-${i + 1}`, state: "PA", pay: role === "day" ? "20" : "31", bill: role === "day" ? "35" : "52" }))).flat(), [
    ...Array.from({ length: 8 }, (_, i): Act[] => [record(weekdays([8, 8, 0, 8, 8, 7]), { job: `day-${i + 1}` }), record(weekdays([0, 0, 4, 0, 0, 4]), { job: `lead-${i + 1}` })]).flat(),
    approved(Array.from({ length: 8 }, (_, i) => [`day-${i + 1}`, `lead-${i + 1}`]).flat()), probe("same-bill", { end }),
  ]),
  // One unpaid week billed right, one unpaid week billed too high and corrected. The first invoice must keep its balance.
  "attack-25-correction-stays-put": base([hundred], [
    record(full, { end: week2, at: noon("2026-12-28") }), { ...approved(), end: week2 }, record(full, { at: undefined }), approved(),
    { ...issue(), as: "untouched" }, { ...issue(), end: week2, as: "too-high" },
    record(weekdays([8, 8]), { end: week2, at: undefined }), { ...approved(), end: week2 }, { ...issue(), end: week2, as: "corrected" },
    probe("surfaces", { invoice: "untouched" }), { ...receipt, at: undefined, invoice: "untouched", amount: "1000" },
  ]),
  "attack-26-moved-week-hours": base([jobAt("PA", "20", "30")], [
    { kind: "move-site", job: "job-1", from: addDay(end, -3), state: "OH", at: open }, record(nine, { at: undefined }), approved(), pay, tax, lock,
  ]),
  "attack-24-credit-tax-cents": base([jobAt("PA", "27", "50"), { ...jobAt("PA", "27", "50"), id: "job-2", worker: "sam" }], [
    record(full), record(weekdays([10, 8, 8, 8, 8]), { job: "job-2" }), approved(["job-1", "job-2"]), issue(),
    { kind: "credit", invoice: "invoice", as: "memo", amount: "50" }, probe("surfaces", { invoice: "invoice" }),
  ], { clients: [{ id: "client-1", tax: "6" }] }),
  "attack-22-preview-parity": base([jobAt("PA", "20.55", "31.15")], [
    ...billed(nine), probe("credit-parity", { invoice: "invoice", amount: "100.35" }), probe("payment-parity", { client: "client-1", invoices: ["invoice"], amount: "500.01" }),
    { kind: "receipt", client: "client-1", as: "deposit", amount: "75" }, probe("credit-rooms", { client: "client-1" }), pay, tax, book,
  ], { clients: [{ id: "client-1", tax: "7.25" }] }),
  "attack-22-one-claim": live([hundred], (end) => [
    record(four, { end, at: undefined }), { ...approved(), end, mode: "double" }, { ...issue(), end, mode: "barrier" }, { ...pay, end, mode: "barrier" },
    { kind: "credit", invoice: "invoice", as: "memo", amount: "15", mode: "double" }, { ...receipt, at: undefined, amount: "40", mode: "double" },
    { ...reverse, mode: "double" }, { ...receipt, at: undefined, as: "whole", amount: "85", mode: "double" },
    { kind: "receipt", client: "client-1", as: "deposit", amount: "20", mode: "double" },
    { kind: "refund", client: "client-1", amount: "20", mode: "double" }, probe("surfaces", { invoice: "invoice" }),
  ]),
  "attack-22-employer-books": base([jobAt("PA", "20", "30"), { ...jobAt("PA", "33", "55", 2), worker: "sam", client: "client-1" }], [
    record(full), record(nine, { job: "job-2" }), approved(["job-1", "job-2"]), issue(), pay, tax, lock,
    probe("gl-employers", { from: "2026-12-21", through: "2026-12-23", at: noon("2026-12-24") }), book,
  ], { employers: [{ id: "firm", name: "Cedar Staffing" }, { id: "birch", name: "Birch Staffing" }], clients: [{ id: "client-1", tax: "6" }],
    workers: [{ id: "pat", employer: "firm" }, { id: "sam", employer: "birch" }] }),
});

const mutations = [
  ["ot_seventh_day", "9", "I1"], ["gl_cash_leg", "receipt-reversal", "I8"],
  ["gl_noncash_settlement", "noncash", "I8"], ["gl_reversal_side", "sales-credit", "I8"],
  ["ach_banking_day", "ach", "I9"], ["vendor_due_date", "vendor", "I7"],
  ["payment_reversal_sign", "receipt-reversal", "I4"], ["deduction_cap", "deduction", "I5"],
  ["contractor_multiple", "7", "I1"], ["double_pay", "1", "I6", "paid hours: "], ["lost_replay_guard", "1", "I10"],
  ["sales_tax_or_credit", "sales-credit", "I3"], ["year_rollover", "year-end", "I12"],
  ["settlement_underpayment", "year-end", "I5", "settled gross: "],
  ["sick_leave_accrual_drop", "sick-ca", "I6", "sick leave bank"], ["meal_penalty_skip", "meal-ca", "I1", "gross quote: "],
  ["placement_fee_drop", "placement-fees", "I8", "GL account Placement fees"], ["opening_ytd_drop", "opening", "I12", "stub YTD gross: "],
  ["give_back_drop", "give-back", "I5", "net after mock tax"], ["overpayment_resolve_drop", "forgive", "I5", "off-payroll resolution"],
  ["prenote_wait_skip", "ach-prenote", "I9", "no money goes to an account"], ["role_guard_drop", "guards-roles", "I14"],
  ["nacha_entry_hash", "ach", "I9", "NACHA file rules N01-N38"], ["credit_preview_drift", "attack-22-preview-parity", "I10", "credit preview offers"],
  ["credit_cap_bypass", "attack-07-credit-cap", "I3", "backoffice.issue_invoice: credits never pass"],
  ["writeoff_aging_leak", "attack-03-writeoff-reads", "I4", "surface: invoice aging"],
  ["gl_employer_bleed", "attack-22-employer-books", "I8", "each legal employer keeps its own ledger"],
  ["repaid_hours_baseline", "attack-21-zero-baseline", "I5", "hours after a repaid zero week"],
] as const;

/** Every length crosses New Year. */
const swarmFrom = (weeks: number) => weeks > 26 ? "2026-06-01" : weeks > 13 ? "2026-08-03" : "2026-10-12";
export function plan(profile: string, seed: number, workers: number, weeks: number, which: string, self: boolean, custom?: unknown): Run[] {
  const get = (id: string): Run => {
    if (id === "race") return { id, workload: decode(race()) };
    if (id === "ach-limit") return { id, workload: decode(achLimit()) };
    const swarm = /^swarm-(\d+)-(\d+)w$/.exec(id);
    if (swarm) return { id, workload: decode(dangerRoom(+swarm[1]!, +swarm[2]!, swarmFrom(+swarm[2]!))), generated: true };
    if (id.startsWith("attack-")) return { id, workload: decode(must(attacks()[id], id)), generated: true };
    if (!Object.hasOwn(golden, id)) throw new Error(`Unknown case ${id}`);
    return { id, workload: decode(golden[id]) };
  };
  if (custom !== undefined) return [{ id: "custom", workload: decode(custom) }];
  if (which !== "-") return [...new Set(which.split(","))].map(get);
  if (self) return [
    ...[...new Set(mutations.map(([, id]) => id))].map((id): Run => ({ id, workload: get(id).workload })),
    ...mutations.map(([plant, id, target, targetCheck]): Run => ({ workload: get(id).workload, id: plant, plant, target, targetCheck, control: id })),
  ];
  if (profile === "quick") return [...Object.keys(golden).map(get), get("race")];
  if (profile === "attacks") return Object.keys(attacks()).map(get);
  if (profile === "danger-room") return [13, 13, 13, 13, 13, 13, 26, 52].map((count, i) => get(`swarm-${seed + i}-${count}w`));
  if (profile === "guards") return Object.keys(golden).filter((id) => id.startsWith("guards-")).map(get);
  if (profile === "quarter") return [{ id: `quarter-${seed}`, workload: decode(quarter(seed)) }];
  if (profile === "scale") return [{ id: `scale-${workers}x${weeks}`, workload: decode(scale(seed, workers, weeks)) }];
  return Array.from({ length: 4 }, (_, i): Run => ({
    id: `seed-${seed + i}`, workload: decode(chaos(seed + i, workers, weeks, i === 3)),
    generated: true,
  }));
}

/** 1-minimal by deletion: try leaving out ever smaller pieces until no single one can go. */
export async function reduce<T>(list: readonly T[], reproduces: (trial: T[]) => Promise<boolean>, remaining = () => true): Promise<T[]> {
  let best = [...list], granularity = 2;
  while (best.length > 1 && remaining()) {
    const size = Math.ceil(best.length / granularity);
    let reduced = false;
    for (let from = 0; from < best.length && remaining(); from += size) {
      const trial = best.filter((_, i) => i < from || i >= from + size);
      if (!trial.length || !await reproduces(trial)) continue;
      best = trial; granularity = Math.max(2, granularity - 1); reduced = true; break;
    }
    if (!reduced) {
      if (granularity >= best.length) break;
      granularity = Math.min(best.length, granularity * 2);
    }
  }
  return best;
}
/** The same workload with other acts, and only the jobs and workers those acts still name. */
function withActs(source: Workload, acts: Act[]): Workload | null {
  const nested = acts.flatMap((a) => a.kind === "branch" ? (a.branches ?? []).flat() as Act[] : []);
  const refs = new Set([...acts, ...nested].flatMap((a) => "job" in a ? [a.job] : a.kind === "approve" ? a.jobs : []));
  const jobs = source.jobs.filter((j) => refs.has(j.id)), workers = source.workers.filter((w) => jobs.some((j) => j.worker === w.id));
  try { return decode({ ...source, acts, jobs, workers }); } catch { return null; }
}
/** Only what one client's work and money needs, up to the act that failed. */
export function focus(source: Workload, step: number): Workload | null {
  const upTo = source.acts.slice(0, step + 1), last = upTo.at(-1);
  if (!last) return null;
  const owner = new Map(upTo.flatMap((a) => "as" in a && "client" in a ? [[a.as, a.client] as const] : []));
  for (const a of upTo) if (a.kind === "credit" && owner.has(a.invoice)) owner.set(a.as, owner.get(a.invoice)!);
  const clientOf = (a: Act): string | undefined => "client" in a && a.client ? a.client : "job" in a && a.job ? source.jobs.find((j) => j.id === a.job)?.client :
    "invoice" in a && a.invoice ? owner.get(a.invoice) : "receipt" in a ? owner.get(a.receipt) : a.kind === "approve" ? source.jobs.find((j) => j.id === a.jobs[0])?.client : undefined;
  const client = clientOf(last);
  if (!client) return null;
  let at: string | undefined;
  const acts = upTo.flatMap((a): Act[] => {
    at = a.at ?? at;
    const mine = a.kind === "tax" || clientOf(a) === client;
    if (!mine) return [];
    // An act that opened a day may be dropped, so the first one kept that day opens it instead.
    const moved = { ...a, ...(at && { at }) };
    at = undefined;
    return [moved];
  });
  return withActs(source, acts);
}

export async function shrink(
  source: Workload, reproduces: (w: Workload) => Promise<boolean>, remaining = () => true,
): Promise<Workload> {
  let best = source;
  const kept = async (acts: Act[]) => {
    const trial = withActs(source, acts);
    if (!trial || !await reproduces(trial)) return false;
    best = trial;
    return true;
  };
  await reduce(source.acts, kept, remaining);
  return best;
}
