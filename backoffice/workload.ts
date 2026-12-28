// Use the fixture checkout's pinned schema library; wiring itself does not declare zod.
import { z } from "../../../base/node_modules/zod/index.js";

const key = z.string().regex(/^[a-z0-9-]+$/);
const nonnegative = z.string().regex(/^\d+(?:\.\d{1,6})?$/);
const day = z.iso.date();
const at = z.iso.datetime({ offset: true });
const state = z.enum(["PA", "TX", "OH", "CA", "CO", "AK", "NV", "KY"]);
const employer = z.strictObject({ id: key, name: z.string(), fein: z.string().optional() });
const client = z.strictObject({
  id: key, tax: nonnegative.optional(), paServiceFee: z.boolean().optional(),
  vendorTerms: z.number().int().min(0).max(365).optional(),
});
const worker = z.strictObject({
  id: key, employer: key, contractor: z.boolean().optional(),
  deduction: z.strictObject({ installment: nonnegative, cap: nonnegative.optional(), annual: nonnegative.optional() }).optional(),
  bank: z.strictObject({ account: z.string().regex(/^\d{4,17}$/), split: nonnegative.optional() }).optional(),
});
const job = z.strictObject({
  id: key, client: key, worker: key, state, pay: nonnegative, bill: nonnegative,
  unit: z.enum(["hour", "day", "week"]).optional(),
  shiftPay: nonnegative.optional(), shiftBill: nonnegative.optional(), vendor: key.optional(),
  certified: z.boolean().optional(),
});
const step = <const K extends string, T extends z.ZodRawShape>(kind: K, fields: T) => z.strictObject({
  kind: z.literal(kind), at: at.optional(), mode: z.enum(["replay", "double", "stale"]).optional(),
  expect: z.string().optional(), ...fields,
});
const acts = z.discriminatedUnion("kind", [
  step("record", { job: key, end: day, days: z.array(nonnegative).length(7), shifts: z.boolean().optional(), bonus: nonnegative.optional() }),
  step("punch", { job: key, end: day, day, hours: z.number().min(0.25).max(18), live: z.boolean().optional() }),
  step("approve", { end: day, jobs: z.array(key).min(1), portal: key.optional() }),
  step("job-premium", { job: key, pay: nonnegative, bill: nonnegative }),
  step("rate", { job: key, from: day, pay: nonnegative, bill: nonnegative, reprice: z.boolean().optional(),
    end: day.optional(), shiftPay: nonnegative.optional(), shiftBill: nonnegative.optional() }),
  step("move-site", { job: key, from: day, state }),
  step("bill", { client: key, end: day, as: key }),
  step("credit", { invoice: key, amount: nonnegative, as: key }),
  step("receipt", {
    client: key, as: key, amount: nonnegative, invoice: key.optional(), msp: nonnegative.optional(),
    allocations: z.array(z.strictObject({ invoice: key, amount: nonnegative, msp: nonnegative.optional() })).optional(),
  }),
  step("undo-receipt", { receipt: key }),
  step("writeoff", { invoice: key, amount: nonnegative }),
  step("refund", { client: key, amount: nonnegative }),
  step("export", { from: day, through: day }),
  step("pay", { client: key, end: day, payDate: day.optional() }),
  step("tax", { retry: z.boolean().optional(), calls: z.number().int().nonnegative().optional() }),
  step("lock", { client: key, end: day, ach: z.boolean().optional() }),
  step("paper-check", { client: key, end: day, worker: key, number: z.string().regex(/^\d+$/) }),
  step("recover", { client: key, end: day, worker: key, limit: nonnegative }),
  step("void", { client: key, end: day, worker: key }),
  step("ach", { client: key, end: day, payDate: day, prepared: day, returned: z.boolean().optional() }),
  step("vendor", { company: key, invoice: key, end: day, issue: z.boolean().optional(), pay: z.boolean().optional() }),
  step("register", { end: day, period: z.enum(["quarter", "year", "ytd"]) }),
  step("certified", { job: key, end: day }),
]);
const workload = z.strictObject({
  version: z.literal(1), seed: z.number().int().min(0).max(4_294_967_295), start: at, zone: z.string(),
  employers: z.array(employer).min(1), clients: z.array(client), workers: z.array(worker), jobs: z.array(job),
  acts: z.array(acts).min(1), unshifted: z.literal(true).optional(), biweeklyAnchor: day.optional(),
});
export const WORKLOAD_SCHEMA = z.toJSONSchema(workload);
export type Workload = z.infer<typeof workload>;
export type Act = z.infer<typeof acts>;
export type Job = z.infer<typeof job>;
export interface Run { id: string; workload: Workload; plant?: string; target?: string; control?: string; generated?: true }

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
    if ((a.mode === "stale" || a.expect !== undefined) && !["record", "bill", "pay"].includes(a.kind))
      throw new Error(`${a.kind} does not accept a stale token or an expected refusal`);
    if (a.mode && (["tax", "export", "register", "certified", "ach"].includes(a.kind) ||
      (a.kind === "vendor" && !a.issue && !a.pay)))
      throw new Error(`${a.kind} has no press for ${a.mode}`);
    for (const name of ["job", "worker", "client", "company", "portal"] as const) {
      const value = (a as Partial<Record<typeof name, string>>)[name];
      if (value && !(name === "job" ? jobs : name === "worker" ? workers : clients).has(value))
        throw new Error(`Unknown ${name} ${value}`);
    }
    if (a.kind === "approve" && a.jobs.some((id) => !recorded.has(`${id}/${a.end}`)))
      throw new Error(`Approval has no prior hours in ${a.end}`);
    if ((a.kind === "record" || a.kind === "punch") && a.mode !== "stale" && (!a.expect || a.expect === "recorded"))
      recorded.add(`${a.job}/${a.end}`);
    if (a.at) {
      const next = Date.parse(a.at);
      if (w.unshifted || clock > next) throw new Error(`Out-of-order workload clock at ${a.at}`);
      clock = next;
    }
    for (const ref of [
      "invoice" in a ? a.invoice : undefined, "receipt" in a ? a.receipt : undefined,
      ...(a.kind === "receipt" ? (a.allocations ?? []).map((p) => p.invoice) : []),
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

function race(): Workload {
  const now = new Date();
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
  const end = addDay(day, -(new Date(day).getUTCDay() || 7));
  return base([jobAt("PA", "20", "30")], [
    { kind: "record", job: "job-1", end, days: full, mode: "replay" },
    { kind: "record", job: "job-1", end, days: nine, mode: "stale", expect: "conflict" },
    { kind: "approve", end, jobs: ["job-1"], mode: "double" },
    { kind: "bill", client: "client-1", end, as: "invoice", mode: "double" },
    { kind: "pay", client: "client-1", end, mode: "double" },
  ], { start: now.toISOString(), unshifted: true });
}

/** Xorshift32. Each fixture makes its own stream, independent of shard order or preceding cases. */
function chaos(seed: number, count: number, weeks: number, profile: string): Workload {
  let state32 = seed || 0x6d2b79f5;
  const roll = (n: number) => {
    state32 ^= state32 << 13; state32 ^= state32 >>> 17; state32 ^= state32 << 5;
    return (state32 >>> 0) % n;
  };
  const sites = ["PA", "CA", "CO", "AK", "NV", "OH", "KY", "TX"] as const;
  const monday = ["2026-12-21", "2026-12-21", "2027-03-08", "2026-10-26"][seed % 4]!;
  const dates = Array.from({ length: weeks }, (_, i) => addDay(monday, i * 7 + 6));
  const people = Array.from({ length: count }, (_, i) => `worker-${i + 1}`);
  const jobs = people.flatMap((worker, i): Job[] => {
    const state = sites[i % sites.length]!;
    if (profile === "chaos" && i === 7) return [{ id: `${worker}-a`, client: "client-v", worker, state: "PA",
      pay: "40", bill: "100", vendor: "vendor" }];
    if (profile === "chaos" && i === 14) return [{ id: `${worker}-a`, client: "client-bank", worker, state: "PA",
      pay: "20", bill: "35" }];
    const rate = state === "NV" ? "17" : String(20 + roll(20));
    const cost = String(Number(rate) + 4 + roll(15));
    return [
      { id: `${worker}-a`, client: "client-1", worker, state, pay: rate, bill: "50",
        ...(i % 4 === 0 ? { shiftPay: "2", shiftBill: "3" } : {}) },
      ...(i % 3 === 0 ? [{ id: `${worker}-b`, client: "client-2", worker, state, pay: cost, bill: "60" }] : []),
    ];
  });
  const acts: Act[] = [];
  const vendor = jobs.some((j) => j.vendor);
  const bank = jobs.find((j) => j.client === "client-bank");
  if (profile === "chaos") {
    acts.push({ kind: "move-site", job: "worker-1-a", from: addDay(monday, 2), state: "OH" });
  }
  for (const [i, end] of dates.entries()) {
    const at = noon(addDay(end, 1));
    for (const j of jobs) {
      const two = jobs.some(({ id }) => id === `${j.worker}-b`);
      const other = j.id.endsWith("-b");
      const days = j.vendor || j === bank ? full : other ? ["0", "0", "0", "0", "0", "8", "5"] :
        j.state === "CA" ? weekdays([10, 8, 8, 8, 8]) : weekdays([8, 8, 8, 8, two ? 4 : 8 + roll(4)]);
      acts.push({ kind: "record", at, job: j.id, end, days, shifts: !!j.shiftPay,
        ...(j.state === "PA" && !j.vendor && j !== bank && roll(3) === 0 ? { bonus: String(35 + roll(120)) } : {}),
        ...(roll(5) === 0 ? { mode: replay } : {}) });
    }
    if (i === 0 && profile === "chaos") acts.push({
      kind: "record", job: "worker-1-a", end, days: nine, mode: "stale", expect: "conflict",
    });
    acts.push({ kind: "approve", end, jobs: jobs.map(({ id }) => id), mode: i === 0 ? "double" : "replay" });
    for (const c of [...new Set(jobs.map(({ client }) => client))]) {
      if (c === "client-1" && i === 0 && profile === "chaos")
        acts.push({ kind: "bill", client: c, end, as: "stale-invoice", mode: "stale", expect: "conflict" });
      acts.push({ kind: "bill", client: c, end, as: `${c}-${i}`, mode: replay });
    }
    acts.push({ kind: "pay", client: "client-1", end, mode: replay }, tax);
    if (i === 0 && bank) {
      const prepared = addDay(end, 1), payDate = addDay(end, 3);
      const client = bank.client;
      acts.push(
        { kind: "rate", job: bank.id, from: addDay(end, -4), pay: "24", bill: "40", end, reprice: true, mode: replay },
        { kind: "bill", client, end, as: "bank-rate-reissue", mode: replay },
        { kind: "pay", client, end, payDate }, tax, { kind: "lock", client, end },
        { kind: "void", client, end, worker: bank.worker, mode: replay },
        { kind: "pay", client, end, payDate }, tax, { kind: "lock", client, end, ach: true, mode: replay },
        { kind: "ach", client, end, prepared, payDate, returned: true },
        { kind: "rate", job: bank.id, from: addDay(end, 3), pay: "28", bill: "46", mode: replay },
      );
    }
    acts.push({ ...receipt, at: undefined, invoice: `client-1-${i}`, as: `receipt-${i}`, amount: "100", msp: i % 2 ? "3" : undefined });
    if (i % 2 === 0) acts.push({ ...reverse, receipt: `receipt-${i}` });
    if (i > 0) {
      acts.push({ kind: "credit", invoice: `client-1-${i}`, as: `credit-${i}`, amount: "15" });
      if (profile === "chaos") acts.push({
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
  }
  const through = addDay(dates.at(-1)!, 1);
  acts.push({ kind: "export", at: noon(addDay(through, 1)), from: addDay(dates[0]!, 1), through });
  return base(jobs, acts, {
    seed, start: `${addDay(monday, -1)}T23:58:00Z`,
    workers: people.map((id) => ({
      id, employer: "firm",
      ...(id === bank?.worker ? { bank: { account: "0001111", split: "200" } } : {}),
    })),
    clients: [
      ...[...new Set(jobs.map((j) => j.client))].map((id) =>
        id === "client-bank" ? { id, tax: "6", paServiceFee: true } :
          id === "client-2" && profile === "chaos" ? { id, tax: "6" } : { id }),
      ...(vendor ? [{ id: "vendor", vendorTerms: 7 }] : []),
    ],
  });
}

const mutations = [
  ["ot_seventh_day", "9", "I1"], ["gl_cash_leg", "receipt-reversal", "I8"],
  ["gl_noncash_settlement", "noncash", "I8"], ["gl_reversal_side", "sales-credit", "I8"],
  ["ach_banking_day", "ach", "I9"], ["vendor_due_date", "vendor", "I7"],
  ["payment_reversal_sign", "receipt-reversal", "I4"], ["deduction_cap", "deduction", "I5"],
  ["contractor_multiple", "7", "I1"],
] as const;

export function plan(profile: string, seed: number, workers: number, weeks: number, which: string, self: boolean, custom?: unknown): Run[] {
  const get = (id: string): Run => {
    if (id === "race") return { id, workload: decode(race()) };
    if (!Object.hasOwn(golden, id)) throw new Error(`Unknown case ${id}`);
    return { id, workload: decode(golden[id]) };
  };
  if (custom !== undefined) return [{ id: "custom", workload: decode(custom) }];
  if (which !== "-") return [get(which)];
  if (self) return [
    ...[...new Set(mutations.map(([, id]) => id))].map(get),
    ...mutations.map(([plant, id, target]): Run => ({ ...get(id), id: plant, plant, target, control: id })),
  ];
  if (profile === "quick") return [...Object.keys(golden).map(get), get("race")];
  if (profile === "quarter") return [get("year-end"), get("wh347"), get("biweekly")];
  return Array.from({ length: profile === "chaos" ? 4 : 1 }, (_, i): Run => ({
    id: `seed-${seed + i}`, workload: decode(chaos(seed + i, workers, weeks, profile)),
    generated: true,
  }));
}

/** 1-minimal by action deletion: try complements until no individual action can be removed. */
export async function shrink(source: Workload, reproduces: (w: Workload) => Promise<boolean>): Promise<Workload> {
  let best = source, granularity = 2;
  while (best.acts.length > 1) {
    const size = Math.ceil(best.acts.length / granularity);
    let reduced = false;
    for (let from = 0; from < best.acts.length; from += size) {
      const acts = best.acts.filter((_, i) => i < from || i >= from + size);
      if (!acts.length) continue;
      const refs = new Set(acts.flatMap((a) => "job" in a ? [a.job] : a.kind === "approve" ? a.jobs : []));
      const jobs = best.jobs.filter((j) => refs.has(j.id));
      const workers = best.workers.filter((w) => jobs.some((j) => j.worker === w.id));
      let trial: Workload;
      try { trial = decode({ ...best, acts, jobs, workers }); } catch { continue; }
      if (!await reproduces(trial)) continue;
      best = trial; granularity = Math.max(2, granularity - 1); reduced = true; break;
    }
    if (!reduced) {
      if (granularity >= best.acts.length) break;
      granularity = Math.min(best.acts.length, granularity * 2);
    }
  }
  return best;
}
