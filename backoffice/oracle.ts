/** Books derived from declared work and money movements, never from the product's calculation helpers. */
export const MOCKS = "MOCKED (not proven): Vertex payroll tax, ADP filings, bank settlement, Kanmon funding, email and SMS delivery.";
/** I14: a caller without the role, or from another workspace, reads nothing and changes nothing. */
export type Invariant = `I${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14}`;
export interface Finding {
  invariant: Invariant; check: string; expected: unknown; actual: unknown; step?: number; exact?: string; source?: "operation";
}
export type Coverage = "PROVEN" | "EXERCISED_ONLY" | "EXPECTED_REFUSAL" | "MOCKED (not proven)"
  | "NOT_IMPLEMENTED" | "NOT_RUN" | "FAIL";

export type Q = readonly [n: bigint, d: bigint];
const zero: Q = [0n, 1n];
const one: Q = [1n, 1n];
const half: Q = [1n, 2n];
const abs = (n: bigint) => n < 0n ? -n : n;
function fraction(n: bigint, d: bigint): Q {
  if (d <= 0n) throw new Error("Rational denominator must be positive");
  let a = abs(n), b = d;
  while (b !== 0n) [a, b] = [b, a % b];
  return [n / a, d / a];
}
export function q(v: string | number | bigint): Q {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(v));
  if (!m) throw new Error(`Not a decimal: ${v}`);
  const places = m[3] ?? "";
  return fraction(BigInt(`${m[1]}${m[2]}${places}`), 10n ** BigInt(places.length));
}
export const plus = (a: Q, b: Q): Q => fraction(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
export const minus = (a: Q, b: Q): Q => plus(a, [-b[0], b[1]]);
export const by = (a: Q, b: Q): Q => fraction(a[0] * b[0], a[1] * b[1]);
export const divided = (a: Q, b: Q): Q => fraction(a[0] * b[1], a[1] * b[0]);
export const sum = (values: readonly Q[]): Q => values.reduce(plus, zero);
const order = (a: Q, b: Q) => a[0] * b[1] - b[0] * a[1];
const min = (a: Q, b: Q) => order(a, b) < 0n ? a : b;
const max = (a: Q, b: Q) => order(a, b) > 0n ? a : b;
export const over = (a: Q, b: Q) => max(zero, minus(a, b));
function rounded(v: Q, places: number): bigint {
  const [n, d] = v;
  const a = abs(n) * 10n ** BigInt(places);
  const magnitude = (2n * a + d) / (2n * d);
  return n < 0n ? -magnitude : magnitude;
}
export function decimal(v: bigint, places = 2): string {
  const p = 10n ** BigInt(places);
  const a = abs(v);
  return `${v < 0n ? "-" : ""}${a / p}${places ? `.${String(a % p).padStart(places, "0")}` : ""}`;
}
export const cents = (v: string | Q) => rounded(typeof v === "string" ? q(v) : v, 2);
export const money = (v: Q) => decimal(cents(v));
export const qty = (v: Q) => decimal(rounded(v, 6), 6).replace(/\.?0+$/, "");
export const BANK_FILE_MODIFIERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
export const nextDay = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);

export interface Work {
  job: string;
  date: string;
  state: string;
  hours: string;
  pay: string;
  bill: string;
  billOt: string;
  billDt: string;
  shiftPay?: string;
  shiftBill?: string;
  /** The day rate buys all straight-time hours for this dated shift. */
  dayRate?: boolean;
  billByDay?: boolean;
  /** An uninterrupted shift may run across midnight; the shift belongs to its declared starting workday. */
  continuousHours?: string;
}
export interface Band extends Work { regular: Q; overtime: Q; double: Q }

/** A fixed workweek; never blend two weeks, even on a biweekly paycheck. Daily premiums count toward the weekly premium. */
export function hourBands(work: readonly Work[], weekEnd: string, straight = false): Band[] {
  const days = Array.from({ length: 7 }, (_, i) => nextDay(weekEnd, i - 6));
  const daysWorked = days.filter((day) => work.some((r) => r.date === day && q(r.hours)[0] > 0)).length;
  const total = sum(work.map((r) => q(r.hours)));
  let weeklyStraight = zero;
  return days.flatMap((day, i) => {
    let dailyHours = zero;
    return work.filter((r) => r.date === day).map((r) => {
      const hours = q(r.hours);
      const seventh = !straight && i === 6 && daysWorked === 7 &&
        (r.state === "CA" || (r.state === "KY" && order(total, q(40)) > 0n));
      const daily = straight ? null : seventh ? q(0) : r.state === "CA" || r.state === "AK" ||
        (r.state === "NV" && order(plus(q(r.pay), q(r.shiftPay ?? "0")), q(18)) < 0n) ? q(8) : r.state === "CO" ? q(12) : null;
      const dtAfter = !straight && r.state === "CA" ? q(seventh ? 8 : 12) : null;
      const end = plus(dailyHours, hours);
      const double = dtAfter === null ? zero : minus(over(end, dtAfter), over(dailyHours, dtAfter));
      const consecutive = !straight && r.state === "CO" && r.continuousHours
        ? min(hours, over(q(r.continuousHours), q(12))) : zero;
      const dailyRegular = daily === null ? hours : max(zero, min(hours, minus(daily, dailyHours)));
      const regular = straight ? hours : min(min(dailyRegular, minus(minus(hours, double), consecutive)), over(q(40), weeklyStraight));
      dailyHours = end;
      weeklyStraight = plus(weeklyStraight, regular);
      return { ...r, regular, overtime: minus(minus(hours, double), regular), double };
    });
  });
}

/** All straight-time earnings including a nondiscretionary production bonus, then the premium on the regular rate. */
export function payroll(
  work: readonly Work[],
  weekEnd: string,
  opts: { contractor?: boolean; bonus?: string; earnedBonus?: Q; production?: boolean; reimburse?: bigint; leave?: bigint; mealCount?: number;
    fixedWeekPay?: { amount: string; covers: string; exempt?: boolean } } = {},
) {
  const bands = hourBands(work, weekEnd, opts.contractor || opts.fixedWeekPay?.exempt);
  const hours = sum(bands.map((r) => q(r.hours)));
  const ordinary = sum(bands.map((r) => r.dayRate && q(r.hours)[0] ? q(r.pay) : by(q(r.hours), q(r.pay))));
  const differential = sum(bands.map((r) => by(q(r.hours), q(r.shiftPay ?? "0"))));
  const bonus = q(opts.bonus ?? "0");
  const earned = opts.earnedBonus ?? bonus;
  const fixedRate = opts.fixedWeekPay ? divided(q(opts.fixedWeekPay.amount), q(opts.fixedWeekPay.covers)) : null;
  const basis = fixedRate && opts.fixedWeekPay && hours[0] ? plus(q(opts.fixedWeekPay.amount),
    opts.fixedWeekPay.exempt ? zero : by(fixedRate, over(hours, q(opts.fixedWeekPay.covers)))) : ordinary;
  const straight = plus(basis, plus(differential, bonus));
  const premiumBasis = plus(differential, earned);
  const rate = hours[0] ? fixedRate ? plus(fixedRate, divided(premiumBasis, hours)) :
    divided(plus(basis, premiumBasis), hours) : zero;
  const regular = sum(bands.map((r) => r.regular));
  const overtime = sum(bands.map((r) => r.overtime));
  const double = sum(bands.map((r) => r.double));
  // California spreads a flat sum over non-overtime hours and owes it again in full, so it leaves the blended rate.
  const flat = earned[0] !== 0n && hours[0] !== 0n && !opts.production && !fixedRate && work.every(({ state }) => state === "CA");
  const multiples = plus(by(half, overtime), double);
  const premium = flat ? plus(by(minus(rate, divided(earned, hours)), multiples), caFlatBonusPremium(earned, regular, overtime, double)) :
    by(rate, multiples);
  const meal = flat ? ferraPremium({ wages: plus(basis, differential), flat: earned, hours, nonOvertime: regular }, opts.mealCount ?? 0) :
    by(rate, q(opts.mealCount ?? 0));
  const exact = plus(plus(plus(straight, premium), meal), q(decimal((opts.reimburse ?? 0n) + (opts.leave ?? 0n))));
  // Narrow secondary policy prediction, not a tolerance or a replacement for
  // exact. Exclude day/salary/contractor or mixed daily-rule cases unless their
  // hourly rounding can be derived from this model without another assumption.
  const regimes = new Set(work.map(({ state }) => ["CA", "AK", "CO", "NV", "KY"].includes(state) ? state : "federal"));
  const ceiling = !opts.fixedWeekPay && !opts.contractor && !work.some((r) => r.dayRate) &&
    regimes.size === 1 && !(regimes.has("CA") && (earned[0] || opts.mealCount))
    ? cents(plus(minus(exact, premium), plus(by(ceilCent(by(half, rate)), overtime), by(ceilCent(rate), double))))
    : null;
  return { hours, regular, overtime, double, rate, differential, premium, exact, gross: cents(exact), ceiling };
}

function ceilCent([n, d]: Q): Q { return fraction((n * 100n + d - 1n) / d, 100n); }
export function ceilingOnly(exact: Q, predicted: bigint | null, actual: bigint) {
  // The amount must equal the separately derived prediction to the cent, so no size limit is needed on top.
  return actual === predicted && actual > cents(exact);
}

export function invoiceTax(bill: Q, cost: Q, percent: string, basis: "gross" | "pa_service_fee") {
  const taxable = basis === "pa_service_fee" ? max(zero, minus(bill, cost)) : bill;
  return cents(divided(by(taxable, q(percent)), q(100)));
}
export interface Billing { subtotal: bigint; tax: bigint; total: bigint; hours: Q; byState: Record<string, bigint>; taxable: Q }
/** One worker's work for one client. Calling separately is what prevents cross-client billing premiums. */
export function billing(work: readonly Work[], end: string, percent = "0", basis: "gross" | "pa_service_fee" = "gross"): Billing {
  const groups = new Map<string, { state: string; charge: Q; cost: Q }>();
  for (const row of hourBands(work, end)) {
    // The fixture contract prices 1× / 1.5× / 2×, including the differential in the hourly rate.
    const bandRates = [
      [row.regular, row.bill, one], [row.overtime, row.billOt, q("1.5")], [row.double, row.billDt, q(2)],
    ] as const;
    const daily = row.billByDay ? [[one, row.bill, one] as const] : bandRates;
    for (const [i, [hours, charge, mult]] of daily.entries()) {
      if (hours[0] === 0n) continue;
      const key = `${row.job}/${row.state}/${i}/${charge}/${row.pay}/${row.shiftPay ?? ""}/${row.shiftBill ?? ""}`;
      const part = groups.get(key) ?? { state: row.state, charge: zero, cost: zero };
      part.charge = plus(part.charge, by(hours, plus(q(charge), by(q(row.shiftBill ?? "0"), mult))));
      part.cost = plus(part.cost, by(hours, by(plus(q(row.pay), q(row.shiftPay ?? "0")), mult)));
      groups.set(key, part);
    }
  }
  let subtotal = 0n, taxable = zero;
  const byState: Record<string, bigint> = {};
  for (const row of groups.values()) {
    const line = cents(row.charge);
    subtotal += line;
    const charge = q(decimal(line));
    taxable = plus(taxable, basis === "pa_service_fee" && row.state === "PA" ? max(zero, minus(charge, row.cost)) : charge);
    byState[row.state] = (byState[row.state] ?? 0n) + line;
  }
  // Tax is owed on the invoice, so it is rounded once there and not on every line.
  const tax = invoiceTax(taxable, zero, percent, "gross");
  return { subtotal, tax, total: subtotal + tax, hours: sum(work.map((r) => r.billByDay ? one : q(r.hours))), byState, taxable };
}
/** Several workers on one invoice: their charges add up first, then the tax is rounded once. */
export function invoiceOf(parts: readonly Billing[], percent = "0"): Billing {
  const byState: Record<string, bigint> = {};
  for (const part of parts) for (const [state, amount] of Object.entries(part.byState)) byState[state] = (byState[state] ?? 0n) + amount;
  const subtotal = parts.reduce((n, p) => n + p.subtotal, 0n), taxable = sum(parts.map((p) => p.taxable));
  const tax = invoiceTax(taxable, zero, percent, "gross");
  return { subtotal, tax, total: subtotal + tax, hours: sum(parts.map((p) => p.hours)), byState, taxable };
}

export function creditTax(concession: bigint, base: bigint, tax: bigint) {
  return base === 0n ? 0n : rounded(fraction(concession * tax, base), 0);
}

export interface CreditLine { id: string; amount: bigint; tax: bigint; credited: bigint; returned: bigint }
/** A credit split over the lines still open, each line rounding its own running tax. Pure: the caller keeps `lines` only once the credit is issued. */
export function creditByLine(lines: readonly CreditLine[], amount: bigint, lineId?: string): { tax: bigint; lines: CreditLine[] } {
  const open = (l: CreditLine) => l.amount > l.credited && (lineId === undefined || l.id === lineId);
  const all = lines.filter(open).reduce((n, l) => n + l.amount - l.credited, 0n);
  let reached = 0n, given = 0n, tax = 0n;
  const next = lines.map((l) => {
    if (!open(l)) return l;
    reached += l.amount - l.credited;
    const upTo = creditTax(amount, all, reached), credited = l.credited + upTo - given, returned = creditTax(credited, l.amount, l.tax);
    given = upTo;
    tax += returned - l.returned;
    return { ...l, credited, returned };
  });
  return { tax, lines: next };
}

export interface ArMovement {
  kind: "invoice" | "credit" | "cash" | "writeoff" | "msp" | "deposit" | "apply" | "refund";
  amount: bigint;
  day: string;
}
export function receivables(movements: readonly ArMovement[]) {
  let ar = 0n, cash = 0n, unapplied = 0n, writtenOff = 0n;
  const settlement = new Map<string, bigint>();
  for (const { kind, amount, day } of movements) {
    if (kind === "invoice") ar += amount;
    if (kind === "credit" || kind === "cash" || kind === "writeoff" || kind === "msp" || kind === "apply") ar -= amount;
    if (kind === "cash" || kind === "deposit") cash += amount;
    if (kind === "deposit") unapplied += amount;
    if (kind === "apply" || kind === "refund") unapplied -= amount;
    if (kind === "refund") cash -= amount;
    if (kind === "writeoff") writtenOff += amount;
    if (kind === "cash" || kind === "apply") settlement.set(day, (settlement.get(day) ?? 0n) + amount);
  }
  const received = [...settlement].filter(([, amount]) => amount > 0n).map(([day]) => day).sort().at(-1);
  return { ar, cash, unapplied, writtenOff, received };
}

export function vendorDue(movements: readonly ArMovement[], terms: number) {
  const { ar, cash, received, writtenOff } = receivables(movements);
  return ar === 0n && cash > 0n && received && writtenOff === 0n ? nextDay(received, terms) : null;
}

/**
 * One employer's paid sick leave bank, walked by date: an adjustment, then leave taken, then one hour earned per 30
 * worked. A week whose leave overdraws the bank or passes the yearly use limit is refused whole, not in part.
 */
export function sickBank(
  days: readonly { date: string; worked: Q; sick: Q }[], adjustments: readonly { date: string; hours: string }[],
  opening: string, annual: string | null, weekEnds: readonly string[],
) {
  const earnedIn = new Map<string, Q>(), usedIn = new Map<string, Q>(), weeks = new Map<string, { paid: boolean; balance: string }>();
  const limit = annual === null ? null : q(annual);
  let bank = q(opening), before = "";
  for (const end of [...weekEnds].sort()) {
    const inWeek = days.filter(({ date }) => nextDay(end, -6) <= date && date <= end);
    const changed = adjustments.filter(({ date }) => before < date && date <= end);
    const dates = [...new Set([...inWeek, ...changed].map(({ date }) => date))].sort();
    const walk = (payLeave: boolean) => {
      const earned = new Map(earnedIn), used = new Map(usedIn);
      let left = bank, short = false;
      for (const date of dates) {
        const year = date.slice(0, 4);
        left = plus(left, sum(changed.filter((c) => c.date === date).map((c) => q(c.hours))));
        const day = inWeek.filter((d) => d.date === date);
        const sick = payLeave ? sum(day.map((d) => d.sick)) : zero;
        left = minus(left, sick);
        used.set(year, plus(used.get(year) ?? zero, sick));
        if (sick[0] && (left[0] < 0n || limit && order(used.get(year)!, limit) > 0n)) short = true;
        const prior = earned.get(year) ?? zero;
        const total = plus(prior, divided(sum(day.map((d) => d.worked)), q(30)));
        const credited = limit ? min(total, limit) : total;
        earned.set(year, credited);
        left = plus(left, minus(credited, prior));
      }
      return { left, short, earned, used };
    };
    const asked = walk(true), result = asked.short ? walk(false) : asked;
    bank = result.left; before = end;
    for (const [year, value] of result.earned) earnedIn.set(year, value);
    for (const [year, value] of result.used) usedIn.set(year, value);
    weeks.set(end, { paid: !asked.short, balance: qty(floored(bank, 6)) });
  }
  return weeks;
}
function floored([n, d]: Q, places: number): Q {
  const scale = 10n ** BigInt(places), scaled = n * scale;
  return fraction((scaled - (((scaled % d) + d) % d)) / d, scale);
}

export function netPay(
  gross: bigint, mockTaxes: bigint,
  deductions: readonly { installment: bigint; cap?: bigint; taken?: bigint; annualCap?: bigint; takenThisYear?: bigint }[],
  recovery = 0n, givenBack = 0n,
) {
  let net = gross - mockTaxes - recovery;
  const held = net < 0n;
  const holds = deductions.map(({ installment, cap, taken = 0n, annualCap, takenThisYear = 0n }) => {
    const limit = [net, cap === undefined ? installment : cap - taken, annualCap === undefined ? installment : annualCap - takenThisYear]
      .reduce((a, b) => a < b ? a : b, installment);
    const takenNow = limit > 0n ? limit : 0n;
    net -= takenNow;
    return takenNow;
  });
  // A deduction taken by mistake comes back untaxed, after this check's own deductions.
  return { net: net + givenBack, holds, held };
}

/** For the PA straight-time fixture: recover no more than the decision, debt, or wages above the floor. */
export function recoverable(gross: bigint, hours: Q, limit: bigint, balance: bigint) {
  const room = gross - cents(by(hours, q("7.25")));
  const amount = [limit, balance, room].reduce((a, b) => a < b ? a : b);
  return amount > 0n ? amount : 0n;
}

export interface JournalLeg { journal: string; day: string; account: string; debit: bigint; credit: bigint }
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false, closed = false;
  const cell = () => { row.push(field); field = ""; closed = false; };
  const line = () => { cell(); rows.push(row); row = []; };
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === ",") cell();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      line();
    } else if (ch === '"' && field === "" && !closed) quoted = true;
    else if (closed || ch === '"') throw new Error("Malformed CSV field");
    else field += ch;
  }
  if (quoted) throw new Error("Open CSV quote at end");
  if (field || row.length || closed) line();
  return rows;
}
export function journal(files: readonly string[]) {
  const journals = new Map<string, { day: string; debit: bigint; credit: bigint }>();
  const accounts = new Map<string, bigint>();
  const legs: JournalLeg[] = [];
  for (const file of files) {
    const [header, ...rows] = parseCsv(file);
    if (!header || header.join("|") !== "Journal No.|Journal Date|Account Name|Journal/Description|Debits|Credits|Name")
      throw new Error("Unknown accounting CSV header");
    const closed = new Set<string>();
    for (const cells of rows) {
      const [id, day, account, , debit, credit] = cells;
      if (cells.length !== 7 || !id || !account || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
          (debit === "") === (credit === "") || !/^\d+\.\d{2}$/.test(debit || credit))
        throw new Error(`Malformed journal leg: ${JSON.stringify(cells)}`);
      if (closed.has(id)) throw new Error(`Noncontiguous journal ${id}`);
      const previous = legs.at(-1)?.journal;
      if (previous && previous !== id) closed.add(previous);
      const d = cents(debit || "0"), c = cents(credit || "0");
      const entry = journals.get(id) ?? { day, debit: 0n, credit: 0n };
      if (entry.day !== day) throw new Error(`Journal ${id} spans days`);
      entry.debit += d; entry.credit += c;
      journals.set(id, entry);
      accounts.set(account, (accounts.get(account) ?? 0n) + d - c);
      legs.push({ journal: id, day, account, debit: d, credit: c });
    }
  }
  return { journals, accounts, legs, trial: [...accounts.values()].reduce((a, b) => a + b, 0n) };
}

/** Federal Reserve processing calendar: Monday observance when a fixed holiday falls on Sunday. */
export function bankingDay(day: string): boolean {
  const date = new Date(`${day}T00:00:00Z`);
  const wd = date.getUTCDay(), month = date.getUTCMonth() + 1, dom = date.getUTCDate();
  if (!wd || wd === 6) return false;
  const fixed = new Set(["01-01", "06-19", "07-04", "11-11", "12-25"]);
  if (fixed.has(day.slice(5)) || (wd === 1 && fixed.has(nextDay(day, -1).slice(5)))) return false;
  const nth = Math.ceil(dom / 7);
  if (wd === 4 && month === 11 && nth === 4) return false;
  return !(wd === 1 && ((month === 1 || month === 2) && nth === 3 || month === 5 && dom >= 25 ||
    month === 9 && nth === 1 || month === 10 && nth === 2));
}
export function bankingDaysAfter(day: string, count: number): string {
  for (let i = 0; i < count; i++) do day = nextDay(day, 1); while (!bankingDay(day));
  return day;
}
export function bankDate(payDay: string, prepared: string, leadDays: number): string {
  let scheduled = payDay, earliest = prepared;
  while (!bankingDay(scheduled)) scheduled = nextDay(scheduled, -1);
  earliest = bankingDaysAfter(earliest, leadDays);
  return scheduled > earliest ? scheduled : earliest;
}

interface AchEntry { code: string; routing: string; account: string; amount: bigint; worker: string; trace: string }
export function nacha(text: string) {
  const records = text.replace(/(?:\r?\n)$/, "").split(/\r?\n/);
  const exactly = (valid: boolean, msg: string) => { if (!valid) throw new Error(`NACHA ${msg}`); };
  const numeric = (line: string, from: number, to: number) => {
    const field = line.slice(from, to);
    exactly(/^[0-9]+$/.test(field), `nonnumeric field ${from + 1}–${to}`);
    return BigInt(field);
  };
  const empty = () => ({ count: 0n, hash: 0n, credit: 0n, debit: 0n });
  const total = empty();
  const files: { sec: string; effective: string; entries: AchEntry[] }[] = [];
  const full = (row: string) => /^[\x20-\x7e]{94}$/.test(row);
  exactly(records.every(full) && records.length % 10 === 0, "expected 94-byte ASCII and blocks of 10");
  const head = records[0];
  exactly(head?.startsWith("101") && head.slice(34, 39) === "09410", "file header");
  let batch: ReturnType<typeof empty> | undefined, finished = false, addenda = false;
  let batchHeader = "";
  const hashLimit = 10_000_000_000n, traces = new Set<string>();
  for (const row of records.slice(1)) {
    if (finished) { exactly(/^9{94}$/.test(row), "non-padding after file control"); continue; }
    if (row[0] === "5") {
      exactly(!batch, "nested batch");
      batch = empty(); batchHeader = row;
      const raw = row.slice(69, 75);
      exactly(/^\d{6}$/.test(raw), "effective date");
      files.push({ sec: row.slice(50, 53), effective: `20${raw.slice(0, 2)}-${raw.slice(2, 4)}-${raw.slice(4)}`, entries: [] });
    } else if (row[0] === "6" && batch) {
      exactly(!addenda, "missing addenda");
      const code = row.slice(1, 3), routing = row.slice(3, 12);
      const checksum = [...routing].reduce((a, digit, i) => a + Number(digit) * [3, 7, 1][i % 3]!, 0);
      exactly(/^\d{9}$/.test(routing) && checksum % 10 === 0, "routing check digit");
      exactly(/^[23][2378]$/.test(code), "unsupported transaction code");
      const amount = numeric(row, 29, 39), trace = row.slice(79);
      exactly(/^\d{15}$/.test(trace) && !traces.has(trace), "duplicate or invalid trace");
      traces.add(trace);
      files.at(-1)!.entries.push({ code, routing, account: row.slice(12, 29).trim(), amount, worker: row.slice(39, 54).trim(), trace });
      batch.count++; batch.hash += numeric(row, 3, 11);
      if (code.endsWith("7") || code.endsWith("8")) batch.debit += amount;
      else batch.credit += amount;
      exactly(row[78] === "0" || row[78] === "1", "addenda indicator");
      addenda = row[78] === "1";
    } else if (row[0] === "7" && batch) {
      exactly(addenda, "unannounced addendum"); batch.count++; addenda = false;
    } else if (row[0] === "8" && batch) {
      exactly(!addenda && row.slice(1, 4) === batchHeader.slice(1, 4) && row.slice(79) === batchHeader.slice(79), "batch linkage");
      exactly(numeric(row, 4, 10) === batch.count && numeric(row, 10, 20) === batch.hash % hashLimit &&
        numeric(row, 20, 32) === batch.debit && numeric(row, 32, 44) === batch.credit, "batch control totals");
      total.count += batch.count; total.hash += batch.hash; total.credit += batch.credit; total.debit += batch.debit;
      batch = undefined;
    } else if (row[0] === "9" && !batch && files.length > 0) {
      exactly(numeric(row, 1, 7) === BigInt(files.length) && numeric(row, 7, 13) === BigInt(records.length / 10) &&
        numeric(row, 13, 21) === total.count && numeric(row, 21, 31) === total.hash % hashLimit &&
        numeric(row, 31, 43) === total.debit && numeric(row, 43, 55) === total.credit, "file control totals");
      finished = true;
    } else exactly(false, `unexpected record ${row[0]}`);
  }
  exactly(finished, "missing file control");
  return { batches: files, ...total };
}
export interface AchDeposit { sec: string; code: string; routing: string; account: string; amount: bigint }
/** What a payroll file must say about one account: PPD, 22 for checking or 32 for savings, and 23 or 33 for a $0.00 test (null). */
export const achDeposit = (type: "checking" | "savings", routing: string, account: string, amount: bigint | null): AchDeposit =>
  ({ sec: "PPD", code: `${type === "checking" ? 2 : 3}${amount === null ? 3 : 2}`, routing, account, amount: amount ?? 0n });
/** What a file does say, code and entry class exactly as written. */
export const achEntries = (file: ReturnType<typeof nacha>): AchDeposit[] =>
  file.batches.flatMap(({ sec, entries }) => entries.map(({ code, routing, account, amount }) => ({ sec, code, routing, account, amount })));
export const achLine = (e: AchDeposit) => `${e.sec}:${e.code}:${e.routing}:${e.account}:${decimal(e.amount)}`;

export interface NachaViolation { check: string; line: number; message: string }
export interface NachaBatch { sec: string; serviceClass: string; effective: string; count: bigint; hash: bigint; debit: bigint; credit: bigint }
/** 3-7-1 weights over the first eight digits. All zero passes the arithmetic, and is still not a bank. */
export function routingCheckDigit(eight: string): number {
  const d = [...eight].map(Number);
  return (10 - (3 * (d[0]! + d[3]! + d[6]!) + 7 * (d[1]! + d[4]! + d[7]!) + (d[2]! + d[5]!)) % 10) % 10;
}
const validRouting = (nine: string) => /^\d{9}$/.test(nine) && !/^0+$/.test(nine) && routingCheckDigit(nine) === Number(nine[8]);
function calendarDay(yymmdd: string): string | null {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const day = `20${yymmdd.slice(0, 2)}-${yymmdd.slice(2, 4)}-${yymmdd.slice(4)}`;
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().startsWith(day) ? day : null;
}
/**
 * Thirty-eight independent file rules. It lists every broken rule and never throws, so one bad byte cannot hide another.
 * N01 width · N02 printable ASCII · N03 blocks of ten · N04 one file header, first · N05 priority code · N06 094/10/1
 * N07 destination routing · N08 creation date and time · N09 file ID modifier · N10 record order · N11 service class known
 * N12 control repeats its header · N13 entry class known · N14 effective date · N15 originator status · N16 batch numbers ascend
 * N17 transaction code known · N18 routing check digit · N19 amount field · N20 prenote and notice of change are $0
 * N21 zero-dollar only on CCD or CTX · N22 live entry above $0 · N23 PPD name · N24 account · N25 addenda indicator is 0 or 1
 * N26 indicator matches the addenda · N27 addenda type and fields, and a COR entry carries its 98 notice · N28 addenda linkage · N29 addenda count · N30 traces ascend
 * N31 trace starts with the ODFI · N32 no forward and return in one batch · N33 service class against debits and credits
 * N34 batch count · N35 batch hash · N36 batch dollars · N37 file control · N38 exact nines after file control
 */
export function validateNachaFile(text: string) {
  const violations: NachaViolation[] = [], batches: NachaBatch[] = [];
  const rows = text.replace(/\r?\n$/, "").split(/\r?\n/);
  const modulus = 10_000_000_000n, maxEntry = 99_999_999_99n, maxControl = 9_999_999_999_99n;
  let at = 0;
  const rule = (n: number, valid: boolean, message: string) => {
    if (!valid) violations.push({ check: `N${String(n).padStart(2, "0")}`, line: at + 1, message });
    return valid;
  };
  const digits = (v: string) => /^\d+$/.test(v) ? BigInt(v) : null;
  const nines = "9".repeat(94);
  type Entry = { code: string; trace: string; announced: boolean; returned: boolean; addenda: string[]; ctx: string; line: number };
  type Open = NachaBatch & { header: string; lastTrace: string; forward: boolean; returned: boolean; entry?: Entry };
  let open: Open | undefined, control = -1, lastBatch = -1n;
  const total = { count: 0n, hash: 0n, debit: 0n, credit: 0n };

  const closeEntry = () => {
    const entry = open?.entry;
    if (!open || !entry) return;
    const here = at, n = entry.addenda.length;
    at = entry.line;
    rule(26, entry.announced === n > 0, `indicator ${entry.announced ? 1 : 0} but ${n} addenda`);
    if (open.sec === "COR") rule(27, entry.returned && n > 0 && entry.addenda.every((row) => row.slice(1, 3) === "98"),
      `COR entry ${entry.code} without a 98 notice of change`);
    if (entry.returned) rule(29, n === 1, `a return or notice carries one addendum, found ${n}`);
    else if (open.sec === "CTX") rule(29, n <= 9999 && digits(entry.ctx) === BigInt(n), `CTX declares ${entry.ctx} addenda, found ${n}`);
    else rule(29, n <= (open.sec === "TEL" ? 0 : 1), `${open.sec} entry has ${n} addenda`);
    at = here;
    open.entry = undefined;
  };
  const addendum = (row: string, entry: Entry) => {
    entry.addenda.push(row);
    const type = row.slice(1, 3), code = row.slice(3, 6), n = entry.addenda.length;
    if (!entry.returned) {
      rule(27, type === "05", `forward entry has addenda type ${type}`);
      rule(28, digits(row.slice(83, 87)) === BigInt(n) && row.slice(87) === entry.trace.slice(8), "05 sequence or entry sequence");
      return;
    }
    rule(28, row.slice(79) === entry.trace, "return addendum trace differs from its entry");
    const originalTrace = /^\d{15}$/.test(row.slice(6, 21)), bank = /^\d{8}$/.test(row.slice(27, 35));
    if (type === "98") {
      const refused = /^C6[1-9]$/.test(code);
      rule(27, open!.sec === "COR" && originalTrace && bank && row.slice(35, 64).trim() !== "" &&
        (refused ? /^C(0[1-9]|1[0-4])$/.test(row.slice(64, 67)) && /^\d{7}$/.test(row.slice(67, 74)) : /^C(0[1-9]|1[0-4])$/.test(code)),
      `98${refused ? "Refused" : ""} fields for ${code}`);
    } else if (type === "99") {
      const dishonored = /^R(6[1789]|70)$/.test(code), contested = /^R7[1-7]$/.test(code);
      const link = /^\d{15}$/.test(row.slice(38, 53)) && /^\d{3}$/.test(row.slice(53, 56)) && /^\d{2}$/.test(row.slice(56, 58));
      const deceased = code !== "R14" && code !== "R15" || calendarDay(row.slice(21, 27)) !== null;
      rule(27, /^R\d{2}$/.test(code) && originalTrace && bank && (dishonored ? link : contested
        ? link && calendarDay(row.slice(21, 27)) !== null && /^\d{3}$/.test(row.slice(35, 38)) && /^\d{15}$/.test(row.slice(58, 73)) &&
          /^\d{3}$/.test(row.slice(73, 76)) && /^\d{2}$/.test(row.slice(76, 78)) : deceased),
      `99${dishonored ? "Dishonored" : contested ? "Contested" : ""} fields for ${code}`);
    } else rule(27, false, `return entry has addenda type ${type}`);
  };

  for (; at < rows.length; at++) {
    const row = rows[at]!, kind = row[0];
    if (control >= 0) { rule(38, row === nines, "only nines may follow file control"); continue; }
    rule(1, row.length === 94, `${row.length} characters`);
    rule(2, /^[\x20-\x7e]*$/.test(row), "not printable ASCII");
    if (at === 0 || kind === "1") {
      if (!rule(4, at === 0 && kind === "1", "one file header, on the first line")) if (kind === "1") continue;
      if (kind === "1") {
        rule(5, row.slice(1, 3) === "01", `priority ${row.slice(1, 3)}`);
        rule(6, row.slice(34, 40) === "094101", `record size, blocking and format ${row.slice(34, 40)}`);
        rule(7, validRouting(row.slice(3, 13).trim()), "immediate destination");
        const time = row.slice(29, 33);
        rule(8, calendarDay(row.slice(23, 29)) !== null && (time === "    " || /^([01]\d|2[0-3])[0-5]\d$/.test(time)), "creation date or time");
        rule(9, /^[A-Z0-9]$/.test(row[33] ?? ""), "file ID modifier");
        continue;
      }
    }
    if (kind === "5") {
      closeEntry();
      rule(10, !open, "batch opened inside a batch");
      const serviceClass = row.slice(1, 4), sec = row.slice(50, 53), effective = calendarDay(row.slice(69, 75)), number = digits(row.slice(87));
      rule(11, ["200", "220", "225"].includes(serviceClass), `service class ${serviceClass}`);
      rule(13, ["PPD", "CCD", "CTX", "WEB", "TEL", "COR"].includes(sec), `entry class ${sec}`);
      rule(14, effective !== null, "effective entry date");
      rule(15, /^[012]$/.test(row[78] ?? ""), "originator status");
      rule(16, number !== null && number > lastBatch, `batch ${row.slice(87)} after ${lastBatch}`);
      lastBatch = number ?? lastBatch;
      open = { header: row, sec, serviceClass, effective: effective ?? "", count: 0n, hash: 0n, debit: 0n, credit: 0n,
        lastTrace: "", forward: false, returned: false };
    } else if (kind === "6") {
      closeEntry();
      if (!rule(10, !!open, "entry outside a batch") || !open) continue;
      const code = row.slice(1, 3), last = code[1]!, amount = digits(row.slice(29, 39)), trace = row.slice(79);
      const known = /^([234][1-46-9]|5[1-6])$/.test(code), returned = known && (last === "1" || last === "6");
      const debit = known && (/[6-9]/.test(last) || code === "55");
      rule(17, known, `transaction code ${code}`);
      rule(18, validRouting(row.slice(3, 12)), `routing ${row.slice(3, 12)}`);
      rule(19, amount !== null && amount <= maxEntry, `amount ${row.slice(29, 39)}`);
      const prenote = known && (last === "3" || last === "8"), remittance = known && (last === "4" || last === "9");
      if (prenote || open.sec === "COR") rule(20, amount === 0n, `${code} must be $0.00`);
      else if (remittance) rule(21, amount === 0n && (open.sec === "CCD" || open.sec === "CTX"), `${code} on ${open.sec}`);
      else if (known && !returned) rule(22, amount !== null && amount > 0n, `live ${code} must be above $0.00`);
      if (open.sec === "PPD") rule(23, row.slice(54, 76).trim() !== "", "individual name is blank");
      rule(24, row.slice(12, 29).trim() !== "", "account number is blank");
      rule(25, row[78] === "0" || row[78] === "1", `addenda indicator ${row[78]}`);
      rule(30, /^\d{15}$/.test(trace) && trace > open.lastTrace, `trace ${trace} after ${open.lastTrace || "none"}`);
      rule(31, trace.slice(0, 8) === open.header.slice(79, 87), `trace ${trace} against ODFI ${open.header.slice(79, 87)}`);
      open[returned ? "returned" : "forward"] = true;
      rule(32, !(open.forward && open.returned), "forward and return entries in one batch");
      open.lastTrace = trace;
      open.count++;
      open.hash += digits(row.slice(3, 11)) ?? 0n;
      open[debit ? "debit" : "credit"] += amount ?? 0n;
      if (known) rule(33, open.serviceClass === "200" || open.serviceClass === (debit ? "225" : "220"), `${code} in service class ${open.serviceClass}`);
      open.entry = { code, trace, announced: row[78] === "1", returned, addenda: [], ctx: row.slice(54, 58), line: at };
    } else if (kind === "7") {
      if (!rule(10, !!open?.entry, "addendum without an entry") || !open?.entry) continue;
      open.count++;
      addendum(row, open.entry);
    } else if (kind === "8") {
      closeEntry();
      if (!rule(10, !!open, "batch control without a batch") || !open) continue;
      rule(10, open.count > 0n, "empty batch");
      rule(12, row.slice(1, 4) === open.serviceClass && row.slice(44, 54) === open.header.slice(40, 50) && row.slice(79) === open.header.slice(79),
        "batch control differs from its header");
      rule(34, digits(row.slice(4, 10)) === open.count, `count ${row.slice(4, 10)}, counted ${open.count}`);
      rule(35, digits(row.slice(10, 20)) === open.hash % modulus, `hash ${row.slice(10, 20)}, computed ${open.hash % modulus}`);
      rule(36, digits(row.slice(20, 32)) === open.debit && digits(row.slice(32, 44)) === open.credit && open.debit <= maxControl && open.credit <= maxControl,
        `debits ${row.slice(20, 32)} and credits ${row.slice(32, 44)}, added ${open.debit} and ${open.credit}`);
      total.count += open.count; total.hash += open.hash; total.debit += open.debit; total.credit += open.credit;
      const { sec, serviceClass, effective, count, hash, debit, credit } = open;
      batches.push({ sec, serviceClass, effective, count, hash, debit, credit });
      open = undefined;
    } else if (kind === "9") {
      closeEntry();
      rule(10, !open && batches.length > 0, "file control before the last batch closed");
      control = at;
      const blocks = BigInt(Math.ceil((at + 1) / 10));
      rule(37, digits(row.slice(1, 7)) === BigInt(batches.length) && digits(row.slice(7, 13)) === blocks &&
        digits(row.slice(13, 21)) === total.count && digits(row.slice(21, 31)) === total.hash % modulus &&
        digits(row.slice(31, 43)) === total.debit && digits(row.slice(43, 55)) === total.credit &&
        total.debit <= maxControl && total.credit <= maxControl, "file control counts, hash, dollars or blocks");
    } else if (at > 0) rule(10, false, `record type ${kind ?? "blank"}`);
  }
  at = rows.length - 1;
  closeEntry();
  rule(3, rows.length % 10 === 0, `${rows.length} records`);
  rule(10, control >= 0, "no file control");
  if (control >= 0) {
    const pad = (10 - (control + 1) % 10) % 10;
    rule(38, rows.length - control - 1 === pad, `${rows.length - control - 1} padding rows, expected ${pad}`);
  }
  return { violations, batches, ...total };
}

/** Exact half-up, away from zero: (|n|·2 + d) / (d·2). */
export function halfUp(n: bigint, d: bigint): bigint {
  const negative = n < 0n !== d < 0n, absNum = abs(n), absDen = abs(d);
  const magnitude = (absNum * 2n + absDen) / (absDen * 2n);
  return negative ? -magnitude : magnitude;
}
/** Alvarado (Cal. 2018): a flat sum is spread over non-overtime hours only, then owed again at 1.5x and 2x. */
export const caFlatBonusPremium = (bonus: Q, nonOvertime: Q, overtime: Q, double: Q): Q => nonOvertime[0] === 0n ? zero :
  by(divided(bonus, nonOvertime), plus(by(q("1.5"), overtime), by(q(2), double)));
/** A bonus that grows with production is spread over every hour worked, so only the extra half and whole remain owed. */
export const caProductionBonusPremium = (bonus: Q, workedMinutes: Q, overtime: Q, double: Q): Q => workedMinutes[0] === 0n ? zero :
  by(divided(by(bonus, q(60)), workedMinutes), plus(by(half, overtime), double));
/** Ferra (Cal. 2021): one hour at the blended regular rate, not at the base wage. */
export const ferraPremium = (e: { wages: Q; production?: Q; flat?: Q; hours: Q; nonOvertime: Q }, owed: number): Q =>
  e.hours[0] === 0n ? zero : by(q(owed), plus(divided(plus(e.wages, e.production ?? zero), e.hours),
    e.flat && e.nonOvertime[0] ? divided(e.flat, e.nonOvertime) : zero));
/** Donohue (Cal. 2021): punches are never rounded. A 29-minute meal, or one that starts at 5:01, owes the premium. */
export function donohueMealOwed(shiftMinutes: number, meals: readonly { after: number; minutes: number }[]): boolean {
  const full = meals.filter(({ minutes }) => minutes >= 30).map(({ after }) => after).sort((a, b) => a - b);
  return shiftMinutes > 300 && !(full[0]! <= 300) || shiftMinutes > 600 && !(full[1]! <= 600);
}
/** United Parcel Service (Cal. App. 2011): at most one meal and one rest premium for a workday. */
export const breakPremiumsOwed = (days: readonly { meals: number; rests: number }[]) =>
  days.reduce((n, { meals, rests }) => n + (meals > 0 ? 1 : 0) + (rests > 0 ? 1 : 0), 0);
/** Mendoza (Cal. 2017): the seventh day counts inside one fixed workweek, never across two. */
export const mendozaSeventhDay = (worked: readonly string[], weekEnd: string) =>
  Array.from({ length: 7 }, (_, i) => nextDay(weekEnd, i - 6)).every((day) => worked.includes(day));
/** Hours already paid at a daily premium never count toward forty again. */
export function withoutPyramiding(days: readonly { hours: Q; overtime: Q; double: Q }[]) {
  const daily = sum(days.map((d) => d.overtime)), double = sum(days.map((d) => d.double));
  const straight = minus(minus(sum(days.map((d) => d.hours)), daily), double), weekly = over(straight, q(40));
  return { regular: minus(straight, weekly), overtime: plus(daily, weekly), double };
}
/** Davis-Bacon with CWHSSA: overtime is 1.5x the higher base; cash in lieu of fringe stays at 1x on every hour. */
export function davisBacon(w: { prevailing: Q; actual: Q; cashFringe: Q; regular: Q; overtime: Q }) {
  const base = max(w.prevailing, w.actual);
  const overtime = by(w.overtime, plus(by(q("1.5"), base), w.cashFringe));
  return { base, overtime, total: plus(by(w.regular, plus(base, w.cashFringe)), overtime) };
}

/** One recruiter's share of the commission on one amount: amount × rate % × share %, rounded to the cent on its own. */
export const commission = (basis: bigint, rate: string, share: number) =>
  rounded(by(by(fraction(basis, 1n), q(rate)), fraction(BigInt(share), 10_000n)), 0);

export function wh347(work: readonly Work[], end: string, earned: bigint, fringe: bigint, deductions: bigint) {
  const days = hourBands(work, end).map(({ date, regular, overtime, double }) =>
    ({ date, straight: qty(regular), overtime: qty(plus(overtime, double)) }));
  return { days, earned: decimal(earned), fringe: decimal(fringe), deductions: decimal(deductions), net: decimal(earned + fringe - deductions) };
}

export const quarterOf = (day: string) => `${day.slice(0, 4)}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}`;
export function payDateTotals(
  checks: readonly { payDate: string; gross: bigint; net: bigint; voided?: boolean }[],
  day: string,
  period: "quarter" | "year" | "ytd",
) {
  const selected = checks.filter((check) => !check.voided && (period === "quarter"
    ? quarterOf(check.payDate) === quarterOf(day)
    : check.payDate.startsWith(day.slice(0, 4)) && (period === "year" || check.payDate <= day)));
  return { count: selected.length, gross: selected.reduce((a, b) => a + b.gross, 0n), net: selected.reduce((a, b) => a + b.net, 0n) };
}

// Reviewed surface, not a copy built at runtime. A new, removed or renamed route needs an explicit ledger edit.
const surface = {
  ats: {
    operations: `aca_people add add_paper add_write_up advert_draft anonymize_resume apply_call_stage approve_hours ask_interview_time
      backdoor_hires book_and_reply build_call_list call_list cards client_replies client_report close_board columns
      company_matches copy_recipients cv delete_note draft_advert draft_call_submittal draft_follow_up draft_hotlist
      draft_hours_question draft_recipients draft_runner_up edit_card edit_job edit_jobs edit_pay edit_recruiter_search
      edit_step_words eeo_report end_client_jobs end_client_leads end_placement erase_person export_i9 fill find
      find_intent home_report hours idle_clients import_hours injury_claims job_from_call jobs mark_attendance
      mark_leads mark_submitted match match_run matches merge move new_hire newest offer_draft offer_shift
      open_lead_batch pipeline_preview pipeline_report pipeline_update pitch placement placement_report placements
      post preview_weeks publish publish_report_page record_claim record_hours record_leave release_hours_billing
      remind_approvers remind_worker remove remove_attendance report_page report_rows resend_booking schedule
      scorecard scorecards screen_answers screen_shortlist screens send_placement_text set_stages share_portal
      share_scorecard start_call_list start_screener submit submitted_cards tag team_report workspace_report written`,
    links: `clock clock_language offer offer_letter portal portal_approve portal_approve_all portal_order portal_vendor
      punch rate request_deletion sign_eligibility submittal worker_credential`,
    publics: "apply careers request_clock_code verify_clock_code worker_link",
    settles: "anonymize_resume ask_interview_time company_matches cv find find_intent offer_draft submit",
    claudeOperations: "columns jobs move",
    routes: "event.screen run.clock_code run.erase run.export run.match",
    lanes: "blob document twilio_verify",
  },
  backoffice: {
    operations: `ats.fees ats.wc_hours adjust_sick_balance commissions compare_payroll compare_payroll_opening confirm_meal
      confirm_payroll_opening correct_payroll_opening correct_wc discard_paycheck download_accounting download_ach
      download_positive_pay draft_invoice draft_statement draft_unemployment_response edit_i9 edit_payroll
      export_accounting finance_invoices give_back_deduction hours import_payroll_opening invoice invoice_aging
      invoice_pdf invoices issue_invoice issue_paychecks issue_vendor_bills kanmon_connect lock_paychecks
      mark_ach_sent mark_paycheck_paid_by_check pay_register pay_run pay_stub pay_vendor_bills payroll_clients
      payroll_opening_correction po_usage preview_invoice_credit preview_payment preview_wc_correction print_paychecks
      redate_paychecks release_opening_week report resolve_overpayment retry_ach reverse_payment
      review_pay_run_hours review_payroll_opening sales_tax save_unemployment_claim set_paycheck_hold sick_leave statements tax_owed
      unbilled undo_ach_sent unemployment_claim_list unemployment_claims unemployment_notice vendor_bills void_ach void_paycheck`,
    links: "pay_stubs portal_invoice_pdf portal_invoices save_worker_payroll worker_payroll worker_w4",
    settles: "compare_payroll download_ach draft_invoice draft_statement finance_invoices import_payroll_opening invoice_pdf kanmon_connect print_paychecks review_payroll_opening",
    routes: "run.ach_prepare run.pay_review run.pay_tax run.tax_match",
    workerOnly: "match_tax_ids",
    lanes: "ach invoice kanmon paychecks tax_ids vertex",
  },
} as const;
/** A worker's figures from the previous provider for one tax year (2026 law; income tax is a flat 10% fixture). */
export function openingFigures(gross: bigint) {
  const capped = (limit: bigint) => gross < limit ? gross : limit;
  const share = (wages: bigint, n: bigint, d: bigint) => rounded(fraction(wages * n, d), 0);
  const social = capped(18_450_000n), unemployment = capped(700_000n), state = capped(1_000_000n);
  const taxes = [
    ["federal_income", share(gross, 1n, 10n), gross], ["social_security_employee", share(social, 62n, 1000n), social],
    ["social_security_employer", share(social, 62n, 1000n), social], ["medicare_employee", share(gross, 145n, 10_000n), gross],
    ["medicare_employer", share(gross, 145n, 10_000n), gross], ["futa", share(unemployment, 6n, 1000n), unemployment],
    ["suta_PA", share(state, 31n, 1000n), state],
  ] as const;
  const withheld = taxes.filter(([code]) => code === "federal_income" || code.endsWith("_employee")).reduce((n, [, tax]) => n + tax, 0n);
  return { net: gross - withheld, taxes, social: { wages: social, tax: 2n * share(social, 62n, 1000n) } };
}
/** ACA look-back: full time means at least 130 hours for each month measured. */
export function acaFullTime(days: readonly { date: string; hours: Q }[], from: string, until: string, months: number) {
  const worked = sum(days.filter((d) => from <= d.date && d.date < until).map((d) => d.hours));
  return minus(worked, q(130 * months))[0] >= 0n;
}
export const routeGroups = ["operations", "links", "publics", "settles", "claudeOperations", "routes", "workerOnly", "lanes"] as const;
export const capability = (module: string, group: string, name: string) => `${module}/${group}/${name}`;
export function coverageLedger(live: readonly string[]): Record<string, Coverage> {
  const ledger: Record<string, Coverage> = {};
  for (const [module, groups] of Object.entries(surface)) {
    for (const [group, keys] of Object.entries(groups)) {
      for (const key of keys.trim().split(/\s+/)) {
        const name = key.includes(".") || group === "lanes" ? key : `${module}.${key}`;
        ledger[capability(module, group, name)] = "NOT_RUN";
      }
    }
  }
  const unknown = live.filter((key) => !Object.hasOwn(ledger, key));
  const removed = Object.keys(ledger).filter((key) => !live.includes(key));
  if (unknown.length || removed.length) throw new Error(`I13 coverage gap: new=${unknown.join(", ")}; removed=${removed.join(", ")}`);
  ledger["backoffice/lanes/vertex"] = "MOCKED (not proven)";
  for (const name of ["ADP filings", "bank settlement", "email and SMS delivery"]) ledger[`provider/${name}`] = "MOCKED (not proven)";
  return ledger;
}
