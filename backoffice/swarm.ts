import * as O from "./oracle.ts";
import type { Bill, Check, Simulation } from "./sim.test.ts";
import type { Act, Job } from "./workload.ts";

const WORD = (1n << 64n) - 1n;
const rotate = (x: bigint, k: bigint) => ((x << k) | (x >> (64n - k))) & WORD;

/** Turns one small seed into well-mixed 64-bit words. */
export function splitMix64(seed: bigint) {
  let state = seed & WORD;
  return () => {
    state = (state + 0x9e3779b97f4a7c15n) & WORD;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & WORD;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & WORD;
    return z ^ (z >> 31n);
  };
}

/** An exact chance or share. No floating point decides what a swarm does. */
export interface Ratio { readonly num: bigint; readonly den: bigint }
export const ratio = (num: number | bigint, den: number | bigint): Ratio => {
  const r = { num: BigInt(num), den: BigInt(den) };
  if (r.den <= 0n || r.num < 0n || r.num > r.den) throw new Error(`Not a share: ${num}/${den}`);
  return r;
};

/** xoshiro256++. The same seed gives the same week on every machine. */
export class Random {
  readonly state: bigint[];
  constructor(seed: bigint | readonly bigint[]) {
    if (typeof seed === "bigint") { const mix = splitMix64(seed); this.state = [mix(), mix(), mix(), mix()]; } else this.state = [...seed];
    if (this.state.length !== 4 || this.state.every((x) => x === 0n)) throw new Error("xoshiro256++ needs four words, not all zero");
  }
  next(): bigint {
    const s = this.state as [bigint, bigint, bigint, bigint];
    const result = (rotate((s[0] + s[3]) & WORD, 23n) + s[0]) & WORD, t = (s[1] << 17n) & WORD;
    s[2] ^= s[0]; s[3] ^= s[1]; s[1] ^= s[2]; s[0] ^= s[3]; s[2] ^= t; s[3] = rotate(s[3], 45n);
    return result;
  }
  /** Lemire: multiply, and draw again only inside the short biased strip. */
  below(n: bigint): bigint {
    if (n <= 0n || n > WORD) throw new Error(`Empty range ${n}`);
    let product = this.next() * n;
    if ((product & WORD) < n) for (const least = ((WORD + 1n) - n) % n; (product & WORD) < least;) product = this.next() * n;
    return product >> 64n;
  }
  int(low: number, high: number) { return low + Number(this.below(BigInt(high - low + 1))); }
  chance({ num, den }: Ratio) { return this.below(den) < num; }
  pick<T>(list: readonly T[]): T {
    if (!list.length) throw new Error("Nothing to pick from");
    return list[this.int(0, list.length - 1)]!;
  }
  shuffle<T>(list: readonly T[]): T[] {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) { const j = this.int(0, i); [out[i], out[j]] = [out[j]!, out[i]!]; }
    return out;
  }
  /** k different members of the list, in their own order. */
  combination<T>(list: readonly T[], k: number): T[] {
    let need = k;
    return list.filter((_, i) => {
      const take = need > 0 && this.below(BigInt(list.length - i)) < BigInt(need);
      if (take) need--;
      return take;
    });
  }
  weighted<T>(rows: readonly (readonly [T, number])[]): T {
    let at = this.below(BigInt(rows.reduce((n, [, w]) => n + w, 0)));
    for (const [value, w] of rows) { if (at < BigInt(w)) return value; at -= BigInt(w); }
    throw new Error("Weights do not add up");
  }
}

/** Rank n is drawn in proportion to 1/n^0.99, over a shuffled list, so a few accounts get most of the traffic and which ones changes by seed. */
export class ZipfianShuffled<T> {
  readonly ranked: readonly T[];
  readonly weights: readonly number[];
  constructor(rng: Random, list: readonly T[], theta = 0.99) {
    this.ranked = rng.shuffle(list);
    // Whole-number weights: the curve is rounded once, here, and every draw after that is exact.
    this.weights = this.ranked.map((_, i) => Math.round(1_000_000 / (i + 1) ** theta));
  }
  draw(rng: Random, allowed: (value: T) => boolean = () => true): T | undefined {
    const rows = this.ranked.flatMap((v, i) => allowed(v) ? [[v, this.weights[i]!] as const] : []);
    return rows.length ? rng.weighted(rows) : undefined;
  }
}

const addDay = O.nextDay;
const noon = (day: string) => `${day}T17:00:00Z`;
const usd = (cents: bigint) => O.decimal(cents);
const week = (...hours: number[]) => Array.from({ length: 7 }, (_, i) => String(hours[i] ?? 0));

const jobs: Job[] = [
  { id: "ada-atlas", client: "atlas", worker: "ada", state: "PA", pay: "22", bill: "36" },
  { id: "bo-atlas", client: "atlas", worker: "bo", state: "PA", pay: "24.35", bill: "41.10" },
  { id: "cy-atlas", client: "atlas", worker: "cy", state: "OH", pay: "21", bill: "38", starts: "later" },
  { id: "dee-bolt", client: "bolt", worker: "dee", state: "PA", pay: "27", bill: "50" },
  { id: "eli-bolt", client: "bolt", worker: "eli", state: "NY", pay: "29.50", bill: "50" },
  { id: "fay-cargo", client: "cargo", worker: "fay", state: "PA", pay: "20.55", bill: "31.15" },
  { id: "gus-delta", client: "delta", worker: "gus", state: "PA", pay: "20", bill: "35" },
  { id: "gus-delta-lead", client: "delta", worker: "gus", state: "PA", pay: "31", bill: "52" },
  { id: "hal-rail", client: "rail", worker: "hal", state: "PA", pay: "25", bill: "44" },
  { id: "ivy-wire", client: "wire", worker: "ivy", state: "PA", pay: "26", bill: "45" },
];
const FIRMS: Record<string, string> = { atlas: "cedar", bolt: "birch", cargo: "cedar", delta: "birch", rail: "cedar", wire: "birch" };

/** One firm with two legal employers, six clients and nine workers, and then `weeks` weeks of whatever the seed decides. */
export const dangerRoom = (seed: number, weeks: number, from: string) => ({
  version: 1 as const, seed, start: `${addDay(from, -1)}T23:58:00Z`, zone: "America/New_York",
  employers: [{ id: "cedar", name: "Cedar Staffing", fein: "12-3456780" }, { id: "birch", name: "Birch Staffing", fein: "12-3456781" }],
  clients: [{ id: "atlas" }, { id: "bolt", tax: "6" }, { id: "cargo", tax: "7.25" }, { id: "delta" }, { id: "rail" }, { id: "wire" }],
  workers: [...new Set(jobs.map((j) => j.worker))].map((id) => ({ id, employer: FIRMS[jobs.find((j) => j.worker === id)!.client]!,
    ...(id === "ada" ? { deduction: { installment: "25", cap: "250" } } : {}),
    ...(id === "hal" ? { bank: { account: "0001111", split: "200" } } : id === "ivy" ? { bank: { account: "0004444" } } : {}) })),
  jobs, acts: [{ kind: "swarm" as const, from, weeks }],
});

export type Swarm = Extract<Act, { kind: "swarm" }>;
type Persona = "recruiter" | "worker" | "approver" | "clerk" | "bank" | "admin";
interface Action { persona: Persona; weight: number; make(c: Crew): Act[] | null }

/** What the crew remembers between presses. The books themselves live in the simulation. */
interface Memory { count: number; gone: string[]; started: string[]; spent: string[]; busy: string[]; murky: string[]; moved: boolean; closed: string[]; settled: Record<string, number> }

export class Crew {
  readonly s: Simulation;
  readonly rng: Random;
  readonly weights: Map<string, number>;
  readonly clients: ZipfianShuffled<string>;
  readonly memory: Memory;
  readonly prefix: string;
  constructor(s: Simulation, rng: Random, from?: Crew, prefix = "") {
    this.s = s; this.rng = rng; this.prefix = prefix;
    this.clients = from?.clients ?? new ZipfianShuffled(rng, s.workload.clients.map((c) => c.id));
    this.memory = from ? structuredClone(from.memory) : { count: 0, gone: [], started: [], spent: [], busy: [], murky: [], moved: false, closed: [], settled: {} };
    // Swarm testing: each seed switches a different handful of actions off, so the others get a chance to pile up.
    const names = Object.keys(ACTIONS), off = new Set(rng.combination(names, rng.int(2, Math.floor(names.length / 3))));
    this.weights = new Map(names.map((name) => [name, off.has(name) ? 0 : ACTIONS[name]!.weight * rng.int(1, 4)]));
  }
  label(kind: string) { return `${this.prefix}${kind}-${++this.memory.count}`; }
  mode(): Act["mode"] { return this.rng.weighted([[undefined, 5], ["replay", 2], ["lost", 2], ["double", 1]] as const); }
  firm(client: string) { return FIRMS[client]!; }
  jobsOf(client: string) { return this.s.jobsByClient.get(client) ?? []; }
  active(end: string) { return this.s.workload.jobs.filter((j) => !this.memory.gone.includes(j.id) && (this.s.cards.get(j.id)?.terms[0]!.from ?? "9") <= end); }
  ends(client: string) { return [...new Set([...this.s.sheets.values()].filter((x) => x.approved && this.s.job(x.job).client === client).map((x) => x.end))].sort(); }
  checks(worker: string, end: string) { return (this.s.checksByWorker.get(worker) ?? []).filter((c) => c.end === end && !c.voided); }
  open(bill: Bill) { return O.receivables(bill.amounts).ar; }
  lowered(client: string) {
    return [...this.s.bills].slice(this.memory.settled[client] ?? 0).some(([, b]) => b.client === client && b.amounts[0]?.kind === "invoice" && b.amounts[0].amount < 0n);
  }
  /** Issued invoices nobody has corrected since, so what is open on each one is known exactly. */
  bills(client: string) {
    // The product spends a correction that lowers a bill on the client's oldest invoice, not on the corrected one (attack-25 records that).
    // So what is open on any one invoice is unknown here until the whole account has been settled.
    const all = [...this.s.bills].slice(this.memory.settled[client] ?? 0);
    if (this.lowered(client)) return [];
    return all.filter(([label, b]) => b.client === client && b.subtotal > 0n && !this.memory.murky.includes(label)).map(([label, bill]) => ({ label, bill, open: this.open(bill) }));
  }
  /** Most presses touch recent work. One in five goes back to something old. */
  recent<T>(list: readonly T[]): T | undefined {
    if (!list.length) return undefined;
    const hot = list.slice(-3), cold = list.slice(0, -3);
    return this.rng.pick(cold.length && this.rng.chance(ratio(1, 5)) ? cold : hot);
  }
  /** A finished week of one job: billed once, paid once, locked, with no credit and no bonus on it. */
  finished(jobAllowed: (j: Job) => boolean = () => true) {
    const rows = [...this.s.sheets.values()].filter((x) => {
      const j = this.s.job(x.job), key = `${j.client}/${x.end}`, paid = this.checks(j.worker, x.end);
      return jobAllowed(j) && !["rail", "wire", "delta"].includes(j.client) && x.approved && O.q(x.bonus)[0] === 0n && !x.reimburse && !this.memory.busy.includes(`${j.worker}/${x.end}`) &&
        this.s.billedAs.get(key) === this.s.revisionsOf(j.client, x.end) && !this.credited(key) && paid.length === 1 && !!paid[0]!.locked && !paid[0]!.recovery &&
        !this.s.recoveries.has(j.worker);
    }).sort((a, b) => a.end.localeCompare(b.end));
    return this.recent(rows);
  }
  credited(key: string) { return [...this.s.bills].some(([, b]) => `${b.client}/${b.end}` === key && b.amounts.some((m) => m.kind === "credit" || m.kind === "writeoff")); }
  /** One line on a taxed invoice, so rounding a credit's tax by line or by invoice gives the same cent. drip-v2 rounds by line, the
   * books by invoice; attack-24 keeps that difference red. Here it would put every later total of the client one cent off. */
  oneLine(client: string, end: string) {
    if (!this.s.workload.clients.find((x) => x.id === client)?.tax) return true;
    const sheets = [...this.s.sheets.values()].filter((x) => x.end === end && this.s.job(x.job).client === client);
    return sheets.length === 1 && sheets.every((x) => O.over(O.sum(x.days.map((h) => O.q(h))), O.q(40))[0] === 0n && O.q(x.bonus)[0] === 0n && !x.reimburse &&
      this.s.card(x.job).terms.every(({ from }) => from <= addDay(end, -6) || from > end));
  }
  /** One invoice for the week that may take a credit, nothing corrected on it and nothing still on its way to it. */
  only(client: string, end: string) {
    return this.oneLine(client, end) && [...this.s.bills].filter(([, b]) => b.client === client && b.end === end && b.subtotal > 0n).length === 1 &&
      this.active(end).filter((j) => j.client === client).every((j) => this.s.sheets.get(`${j.id}/${end}`)?.approved);
  }
  /** New hours for a finished week, through approval and a corrected invoice. */
  revise(x: { job: string; end: string }, days: string[]): Act[] {
    const j = this.s.job(x.job);
    for (const { label, bill } of this.bills(j.client)) if (bill.end === x.end) this.memory.murky.push(label);
    const as = this.label("fix"), portal = j.client === "bolt" || j.client === "cargo";
    this.memory.murky.push(as);
    return [{ kind: "record", job: x.job, end: x.end, days, mode: this.mode() },
      ...(portal && this.weights.get("question") ? [{ kind: "question" as const, job: x.job, end: x.end }] : []),
      { kind: "approve", end: x.end, jobs: [x.job], ...(portal && { portal: j.client }), mode: this.mode() },
      { kind: "bill", client: j.client, end: x.end, as, mode: this.mode() }];
  }
  settle(client: string, end: string, payDate?: string): Act[] {
    return [{ kind: "pay", client, end, mode: this.mode(), ...(payDate && { payDate }) }, { kind: "tax" }, { kind: "lock", client, end, mode: this.mode() }];
  }
  paper(c: Check): Act[] {
    return c.paidOut ? [] : [{ kind: "paper-check", client: c.client, end: c.end, worker: c.worker, number: String(10_000 + ++this.memory.count), mode: this.mode() }];
  }
  /** What the books still allow to come off a client's week without leaving it in credit. */
  roomBelow(client: string, end: string) { return this.bills(client).filter(({ bill }) => bill.end === end).reduce((n, b) => n + b.open, 0n); }
  turn(): Act[] {
    for (let tries = 0; tries < 8; tries++) {
      const live = [...this.weights].filter(([, w]) => w);
      const acts = ACTIONS[this.rng.weighted(live)]!.make(this);
      if (acts?.length) return acts;
    }
    return [];
  }
}
const must = <T>(x: T | undefined): T => { if (x === undefined) throw new Error("Danger room lost a record"); return x; };

const ACTIONS: Record<string, Action> = {
  // Chaotic recruiter
  "rate-ahead": { persona: "recruiter", weight: 2, make(c) {
    const j = c.rng.pick(c.active(c.s.today()).filter((x) => x.client === "atlas")), card = c.s.card(j.id), last = card.terms.at(-1)!;
    const from = addDay(c.s.today(), 2);
    if (last.from >= from) return null;
    return [{ kind: "rate", job: j.id, from, pay: O.money(O.plus(O.q(last.pay), O.q("0.75"))), bill: O.money(O.plus(O.q(last.bill), O.q("1.10"))), mode: c.mode() }];
  } },
  "state-transfer": { persona: "recruiter", weight: 1, make(c) {
    if (c.memory.moved || c.memory.gone.includes("ada-atlas")) return null;
    c.memory.moved = true;
    return [{ kind: "move-site", job: "ada-atlas", from: addDay(c.s.today(), 2), state: "OH", mode: c.mode() }];
  } },
  "backdated-start": { persona: "recruiter", weight: 3, make(c) {
    const j = c.s.workload.jobs.find((x) => x.starts === "later" && !c.memory.started.includes(x.id));
    if (!j) return null;
    c.memory.started.push(j.id);
    return [{ kind: "start", job: j.id, from: addDay(c.s.today(), -7) }];
  } },
  "terminate": { persona: "recruiter", weight: 1, make(c) {
    const j = c.s.job("dee-bolt");
    if (c.memory.gone.length || c.s.today() < addDay(c.s.hiredOn, 80)) return null;
    c.memory.gone.push(j.id);
    return [{ kind: "separate", job: j.id, day: c.s.today() }];
  } },
  // Late or flaky worker
  "amend-up": { persona: "worker", weight: 3, make(c) {
    const x = c.finished();
    if (!x) return null;
    const at = x.days.findIndex((h) => h === "0"), days = x.days.map((h, i) => i === at ? "6" : h), j = c.s.job(x.job);
    if (at < 0) return null;
    c.memory.busy.push(`${j.worker}/${x.end}`);
    return [...c.revise(x, days), ...c.settle(j.client, x.end)];
  } },
  "amend-down": { persona: "worker", weight: 3, make(c) {
    const x = c.finished();
    if (!x) return null;
    const at = x.days.findLastIndex((h) => h !== "0"), days = x.days.map((h, i) => i === at ? "0" : h), j = c.s.job(x.job);
    if (at < 1 || c.roomBelow(j.client, x.end) < 60_000n) return null;
    c.memory.busy.push(`${j.worker}/${x.end}`);
    // Later pay can only give back what was paid in this same quarter.
    const later = j.id === "fay-cargo" && c.rng.chance(ratio(1, 2)) && O.quarterOf(c.checks(j.worker, x.end)[0]!.payDate) === O.quarterOf(c.s.today());
    return [...c.paper(c.checks(j.worker, x.end)[0]!), ...c.revise(x, days), { kind: "recover", client: j.client, end: x.end, worker: j.worker, mode: c.mode(),
      ...(later ? { limit: "20" } : { choice: c.rng.pick(["outside", "waive"] as const) }) }];
  } },
  "zero-and-back": { persona: "worker", weight: 2, make(c) {
    const x = c.finished(), j = x && c.s.job(x.job);
    if (!x || !j || c.roomBelow(j.client, x.end) < c.s.billing(j.client, x.end).total) return null;
    c.memory.busy.push(`${j.worker}/${x.end}`);
    return [...c.paper(c.checks(j.worker, x.end)[0]!), ...c.revise(x, week()), { kind: "recover", client: j.client, end: x.end, worker: j.worker, choice: "outside", mode: c.mode() },
      ...c.revise(x, week(8, 8, 4)), { kind: "attack", what: "outside-refund", client: j.client, end: x.end, worker: j.worker }];
  } },
  // Disputing client approver. "question" is a switch: a disputed revision goes back once before it is approved.
  "question": { persona: "approver", weight: 1, make: () => null },
  "credit": { persona: "approver", weight: 4, make(c) {
    const client = c.clients.draw(c.rng, (id) => c.bills(id).some((b) => b.open >= 30_000n));
    const b = client && c.recent(c.bills(client).filter((x) => x.open >= 30_000n && c.s.invoiced.has(`${client}/${x.bill.end}`) && c.only(client, x.bill.end)));
    if (!b) return null;
    const amount = client === "bolt" ? "50" : c.rng.pick(["15", "33.33", "71.05"]);
    return Array.from({ length: c.rng.int(1, 3) }, () => ({ kind: "credit" as const, invoice: b.label, as: c.label("memo"), amount, mode: c.mode() }));
  } },
  "write-off": { persona: "approver", weight: 2, make(c) {
    const client = c.clients.draw(c.rng, (id) => c.bills(id).some((b) => b.open > 10_000n));
    const b = client && c.recent(c.bills(client).filter((x) => x.open > 10_000n));
    if (!b) return null;
    const left = BigInt(c.rng.int(1, 9_999));
    return [{ kind: "receipt", client: client!, invoice: b.label, as: c.label("near"), amount: usd(b.open - left), mode: c.mode() },
      { kind: "writeoff", invoice: b.label, amount: usd(left), mode: c.mode() }, { kind: "attack", what: "surfaces", invoice: b.label }];
  } },
  // Accounts payable clerk
  "short-three": { persona: "clerk", weight: 3, make(c) {
    const client = c.clients.draw(c.rng, (id) => c.bills(id).filter((b) => b.open > 0n).length >= 3);
    if (!client) return null;
    const rows = c.bills(client).filter((b) => b.open > 0n).slice(0, 3), sum = rows.reduce((n, r) => n + r.open, 0n);
    return [{ kind: "attack", what: "payment-parity", client, invoices: rows.map((r) => r.label), amount: usd(sum - BigInt(c.rng.int(1, Number(rows[2]!.open)))) }];
  } },
  "pay-and-undo": { persona: "clerk", weight: 3, make(c) {
    const client = c.clients.draw(c.rng, (id) => c.bills(id).some((b) => b.open > 0n));
    const b = client && c.recent(c.bills(client).filter((x) => x.open > 0n));
    if (!b) return null;
    const as = c.label("bounced");
    return [{ kind: "receipt", client: client!, invoice: b.label, as, amount: usd(b.open), mode: c.mode() },
      { kind: "undo-receipt", receipt: as, mode: c.mode() }, { kind: "attack", what: "surfaces", invoice: b.label }];
  } },
  "partial": { persona: "clerk", weight: 3, make(c) {
    const client = c.clients.draw(c.rng, (id) => c.bills(id).some((b) => b.open > 200n));
    const b = client && c.recent(c.bills(client).filter((x) => x.open > 200n));
    return b ? [{ kind: "receipt", client: client!, invoice: b.label, as: c.label("part"), amount: usd(BigInt(c.rng.int(100, Number(b.open) - 1))), mode: c.mode() }] : null;
  } },
  "overpay": { persona: "clerk", weight: 2, make(c) {
    const client = c.clients.draw(c.rng, (id) => c.bills(id).some((b) => b.open > 0n));
    const b = client && c.recent(c.bills(client).filter((x) => x.open > 0n));
    if (!b) return null;
    const extra = BigInt(c.rng.int(1_000, 20_000)), use = extra < b.open ? extra : b.open;
    return [{ kind: "receipt", client: client!, as: c.label("extra"), amount: usd(extra), employer: c.firm(client!), mode: c.mode() }, { kind: "attack", what: "credit-rooms", client: client! },
      ...(c.rng.chance(ratio(2, 3)) ? [{ kind: "attack" as const, what: "apply-credit" as const, invoice: b.label, amount: usd(use) }] : [])];
  } },
  "mismatch": { persona: "clerk", weight: 2, make(c) {
    const client = c.clients.draw(c.rng, (id) => c.bills(id).some((b) => b.open > 0n));
    const b = client && c.recent(c.bills(client).filter((x) => x.open > 0n));
    return b ? [{ kind: "attack", what: "pay-mismatch", invoice: b.label }] : null;
  } },
  // The bank itself acts in the weekly cycle; these two decide how rough it is.
  "bank-return": { persona: "bank", weight: 2, make: () => null },
  "new-bank": { persona: "bank", weight: 2, make: () => null },
  // Two people in the back office at once
  "void-reissue": { persona: "admin", weight: 2, make(c) {
    const x = c.finished((j) => !c.s.checks.some((k) => k.worker === j.worker && k.paidOut && k.end > c.s.today())), j = x && c.s.job(x.job);
    if (!x || !j || c.checks(j.worker, x.end)[0]!.paidOut) return null;
    return [{ kind: "void", client: j.client, end: x.end, worker: j.worker, mode: c.mode() }, ...c.settle(j.client, x.end)];
  } },
  "change-id": { persona: "admin", weight: 3, make(c) {
    const client = c.clients.draw(c.rng, (id) => c.bills(id).some((b) => b.open > 200n));
    const b = client && c.recent(c.bills(client).filter((x) => x.open > 200n));
    return b ? [{ kind: "attack", what: "change-id", invoice: b.label, amount: usd(BigInt(c.rng.int(100, Number(b.open) - 1))) }] : null;
  } },
  "preview": { persona: "admin", weight: 2, make(c) {
    const client = c.clients.draw(c.rng, (id) => c.bills(id).some((b) => b.open > 30_000n && c.only(id, b.bill.end) && c.s.invoiced.has(`${id}/${b.bill.end}`)));
    const b = client && c.recent(c.bills(client).filter((x) => x.open > 30_000n && c.only(client, x.bill.end) && c.s.invoiced.has(`${client}/${x.bill.end}`)));
    return b ? [{ kind: "attack", what: "credit-parity", invoice: b.label, amount: "50" }] : null;
  } },
  "lock-race": { persona: "admin", weight: 2, make: () => null },
  "stale": { persona: "admin", weight: 2, make: () => null },
};
export const PERSONAS = Object.fromEntries(Object.entries(ACTIONS).map(([name, { persona }]) => [name, persona]));

/** One week after another: hours, approval, invoices, payroll and the bank, with the crew's own ideas in between. */
export async function* danger(c: Crew, { from, weeks }: Swarm): AsyncGenerator<Act> {
  const { s, rng } = c, on = (name: string) => (c.weights.get(name) ?? 0) > 0, later: { job: string; end: string }[] = [];
  let newBank: { end: string; step: number; ready?: string } | undefined;
  const branchAt = Math.floor(weeks / 2), redateAt = "2026-12-27";
  for (let n = 0; n < weeks; n++) {
    const end = addDay(from, 7 * n + 6), monday = addDay(end, 1);
    let at: { at?: string } = { at: noon(monday) };
    const timed = <A extends Act>(act: A): A => { const out = { ...act, ...at }; at = {}; return out; };
    if (n && n % 4 === 0) {
      yield timed({ kind: "export", from, through: addDay(monday, -1) });
      yield { kind: "aging", day: addDay(monday, -1) };
      for (const { id: client } of s.workload.clients) if (c.lowered(client)) {
        yield { kind: "attack", what: "settle-account", client };
        c.memory.settled[client] = s.bills.size;
      }
      yield { kind: "register", end: monday, period: "year" };
    }
    const due = c.active(end).map((j) => ({ job: j.id, end })), arrived = later.splice(0);
    for (const x of due) {
      const j = s.job(x.job), bank = j.client === "rail" || j.client === "wire";
      if (!bank && j.client !== "delta" && rng.chance(ratio(1, 9))) { later.push(x); continue; }
      const days = j.id === "gus-delta-lead" ? week(0, 0, 4, 0, 0, 0, rng.int(3, 8)) : j.client === "cargo" && rng.chance(ratio(1, 3)) ? ["7.25", "8.5", "8", "9.75", "8", "0", "0"] :
        rng.pick([week(8, 8, 8, 8, 8), week(9, 9, 9, 9, 9), week(8, 8, 8, 8, 4), week(10, 10, 8, 8, 6), week(8, 8, 0, 8, 8, 7)]);
      yield timed({ kind: "record", ...x, days, mode: c.mode(),
        ...(j.id === "gus-delta" && rng.chance(ratio(1, 2)) ? { bonus: String(rng.int(30, 160)) } : {}),
        ...(j.id === "bo-atlas" && rng.chance(ratio(1, 6)) ? { reimburse: { expense: "30", mileage: "20.15" } } : {}) });
      if (on("stale") && rng.chance(ratio(1, 12))) yield { kind: "record", ...x, days: week(1), mode: "stale", expect: "conflict" };
    }
    for (const x of arrived) yield timed({ kind: "record", ...x, days: week(8, 8, 8, 8, 8), mode: c.mode() });
    const cutoff: { job: string; end: string }[] = [], ready = [...arrived, ...due.filter((x) => !later.includes(x))];
    for (const x of ready) {
      const { client } = s.job(x.job), portal = client === "bolt" || client === "cargo";
      if (client === "atlas" && rng.chance(ratio(1, 8))) { cutoff.push(x); continue; }
      if (portal && on("question") && rng.chance(ratio(1, 6))) yield { kind: "question", ...x };
      yield { kind: "approve", end: x.end, jobs: [x.job], ...(portal && { portal: client }), mode: c.mode() };
    }
    for (let round = 0; round < 2; round++) {
      if (round) {
        if (!cutoff.length) break;
        // The approver answers after the cutoff: the same week is billed and paid a second time, for the new hours only.
        for (const x of cutoff) yield { kind: "approve", end: x.end, jobs: [x.job], mode: c.mode() };
      }
      const pairs = [...new Set(ready.map((x) => `${s.job(x.job).client}/${x.end}`))].map((k) => k.split("/") as [string, string]);
      for (const [client, e] of pairs) if (s.revisionsOf(client, e) && s.billedAs.get(`${client}/${e}`) !== s.revisionsOf(client, e)) {
        if (on("stale") && rng.chance(ratio(1, 10))) yield { kind: "bill", client, end: e, as: "stale", mode: "stale", expect: "conflict" };
        const as = c.label(client), again = s.billedAs.has(`${client}/${e}`);
        yield { kind: "bill", client, end: e, as, mode: c.mode() };
        if (again) c.memory.murky.push(as);
        const solo = c.jobsOf(client);
        if (!round && !again && solo.length === 1 && client === "rail" && e === end && on("rate-ahead") && rng.chance(ratio(1, 4))) {
          const term = s.card(solo[0]!.id).terms.at(-1)!;
          if (term.from >= addDay(end, -4)) continue;
          yield { kind: "rate", job: solo[0]!.id, from: addDay(end, -4), end, reprice: true, pay: O.money(O.plus(O.q(term.pay), O.q("0.50"))), bill: O.money(O.plus(O.q(term.bill), O.q(1))), mode: c.mode() };
          const fix = c.label("reprice");
          yield { kind: "bill", client, end, as: fix, mode: c.mode() };
          c.memory.murky.push(as, fix);
        }
      }
      for (const [client, e] of pairs) if (s.owed(client, e) > 0n) {
        const bank = client === "rail" || client === "wire", jan = e === redateAt && client === "cargo" && s.today() <= "2026-12-31";
        // The bank closed this account. Until a new one is tested, the client's worker is paid on paper.
        // Nacha gives the bank three banking days to reject the $0.00 test, and a holiday is not one.
        const testing = client === "wire" && newBank?.step === 2 && monday < newBank.ready!;
        const closed = c.memory.closed.includes(client) || testing, deposit = bank && !closed;
        const payDate = bank ? addDay(monday, 2) : jan ? "2026-12-31" : undefined;
        if (on("stale") && rng.chance(ratio(1, 10))) yield { kind: "pay", client, end: e, mode: "stale", expect: "conflict", ...(payDate && { payDate }) };
        yield { kind: "pay", client, end: e, mode: c.mode(), ...(payDate && { payDate }) };
        const single = c.jobsOf(client).length === 1 || client === "delta", worker = c.jobsOf(client)[0]!.worker;
        if (single && !bank && !jan && rng.chance(ratio(1, 8))) {
          yield { kind: "discard", client, end: e, worker, mode: c.mode() };
          yield { kind: "pay", client, end: e, mode: c.mode() };
        }
        yield { kind: "tax" };
        // An agreed recovery stays inside its quarter, so that check cannot move to January. It is discarded and paid again there.
        if (jan && s.checks.some((k) => k.worker === worker && k.end === e && !k.voided && k.recovery)) {
          yield { kind: "discard", client, end: e, worker }; yield { kind: "pay", client, end: e, payDate: "2027-01-04" }; yield { kind: "tax" };
        } else if (jan) { yield { kind: "redate", client, end: e, worker, payDate: "2027-01-04", mode: c.mode() }; yield { kind: "tax" }; }
        if (single && !bank && !jan && on("lock-race") && rng.chance(ratio(1, 4))) {
          yield { kind: "attack", what: "lock-race", client, end: e, worker };
          if (s.owed(client, e) > 0n) { yield { kind: "pay", client, end: e }; yield { kind: "tax" }; }
        }
        if (s.checks.some((k) => k.client === client && k.end === e && !k.locked && !k.voided)) yield { kind: "lock", client, end: e, mode: c.mode(), ...(deposit && { ach: true }) };
        if (bank && closed) { yield* c.paper(c.checks(worker, e).findLast((k) => k.locked)!); continue; }
        if (!bank) continue;
        const ach = { kind: "ach" as const, client, end: e, payDate: payDate!, prepared: monday };
        const paid = () => c.checks(worker, e).findLast((k) => k.locked)!;
        if (client === "wire" && newBank?.step === 1) {
          newBank.step = 2;
          newBank.ready = O.bankingDaysAfter(O.bankDate(payDate!, monday, 1), 3);
          yield { ...ach, prenote: true };
          yield* c.paper(paid());
        } else if (on("bank-return") && n > 0 && !newBank && rng.chance(ratio(1, 3))) {
          yield { ...ach, returned: true, code: rng.pick(["R01", "R02", "R03", "R07"] as const) };
          if (client === "wire") yield { kind: "ach-return-again", client, end: e };
          if (client === "wire" && on("new-bank") && !newBank && n + 3 < weeks) {
            newBank = { end: e, step: 1 };
            yield { kind: "new-bank", worker, routing: "026009593", account: "0003333" };
          } else { c.memory.closed.push(client); yield* c.paper(paid()); }
        } else yield { ...ach, sent: true };
        if (client === "wire" && newBank?.step === 2 && newBank.end < addDay(e, -7)) {
          newBank.step = 3;
          // The bank may only pay it again inside the quarter it was first paid in. After that it takes a paper check.
          if (O.quarterOf(O.bankDate(payDate!, monday, 1)) !== O.quarterOf(addDay(newBank.end, 3))) { yield* c.paper(c.checks(worker, newBank.end).findLast((k) => k.locked)!); continue; }
          yield { kind: "lock", client, end: newBank.end, ach: true };
          yield { kind: "ach", client, end: newBank.end, payDate: addDay(newBank.end, 3), prepared: monday, sent: true };
        }
      }
    }
    for (let i = rng.int(2, 4); i > 0; i--) yield* c.turn();
    if (n === branchAt) yield { kind: "branch", width: 3 };
  }
}
