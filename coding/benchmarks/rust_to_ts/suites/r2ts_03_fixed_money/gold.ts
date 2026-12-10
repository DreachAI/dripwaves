export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export interface Currency {
  readonly code: string;
  readonly minorUnits: number;
}

export interface Money {
  readonly amount: bigint;
  readonly currency: Currency;
}

export type MoneyError =
  | "InvalidCurrency"
  | "InvalidScale"
  | "CurrencyMismatch"
  | "Overflow"
  | "DivisionByZero"
  | "EmptyRatios"
  | "NegativeRatio"
  | "ZeroRatioSum"
  | "InvalidFormat";

const I64_MIN = -9223372036854775808n;
const I64_MAX = 9223372036854775807n;

function isI64(v: bigint): boolean {
  return v >= I64_MIN && v <= I64_MAX;
}

function validateCurrency(c: Currency): Result<null, MoneyError> {
  if (c.code.length !== 3) {
    return { ok: false, error: "InvalidCurrency" };
  }
  for (let i = 0; i < 3; i += 1) {
    const ch = c.code.charCodeAt(i);
    if (ch < 65 || ch > 90) {
      return { ok: false, error: "InvalidCurrency" };
    }
  }
  if (!Number.isInteger(c.minorUnits) || c.minorUnits < 0 || c.minorUnits > 6) {
    return { ok: false, error: "InvalidScale" };
  }
  return { ok: true, value: null };
}

function sameCurrency(a: Currency, b: Currency): boolean {
  return a.code === b.code && a.minorUnits === b.minorUnits;
}

function allDigits(s: string): boolean {
  if (s.length === 0) return false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s.charCodeAt(i);
    if (ch < 48 || ch > 57) return false;
  }
  return true;
}

export function createMoney(amount: bigint, currency: Currency): Result<Money, MoneyError> {
  const valid = validateCurrency(currency);
  if (!valid.ok) return valid;
  if (!isI64(amount)) {
    return { ok: false, error: "Overflow" };
  }
  return {
    ok: true,
    value: { amount, currency: { code: currency.code, minorUnits: currency.minorUnits } },
  };
}

export function addMoney(a: Money, b: Money): Result<Money, MoneyError> {
  if (!sameCurrency(a.currency, b.currency)) {
    return { ok: false, error: "CurrencyMismatch" };
  }
  const amount = a.amount + b.amount;
  if (!isI64(amount)) {
    return { ok: false, error: "Overflow" };
  }
  return { ok: true, value: { amount, currency: { ...a.currency } } };
}

export function subMoney(a: Money, b: Money): Result<Money, MoneyError> {
  if (!sameCurrency(a.currency, b.currency)) {
    return { ok: false, error: "CurrencyMismatch" };
  }
  const amount = a.amount - b.amount;
  if (!isI64(amount)) {
    return { ok: false, error: "Overflow" };
  }
  return { ok: true, value: { amount, currency: { ...a.currency } } };
}

export function mulRatioBankers(money: Money, num: bigint, den: bigint): Result<Money, MoneyError> {
  if (!isI64(num) || !isI64(den)) {
    return { ok: false, error: "Overflow" };
  }
  if (den === 0n) {
    return { ok: false, error: "DivisionByZero" };
  }
  let n = money.amount * num;
  let d = den;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const neg = n < 0n;
  const absN = neg ? -n : n;
  const q = absN / d;
  const r = absN % d;
  const twiceR = r * 2n;
  let roundedAbs = q;
  if (twiceR > d) {
    roundedAbs = q + 1n;
  } else if (twiceR === d && q % 2n === 1n) {
    roundedAbs = q + 1n;
  }
  const signed = neg ? -roundedAbs : roundedAbs;
  if (!isI64(signed)) {
    return { ok: false, error: "Overflow" };
  }
  return { ok: true, value: { amount: signed, currency: { ...money.currency } } };
}

export function allocate(money: Money, ratios: readonly bigint[]): Result<Money[], MoneyError> {
  if (ratios.length === 0) {
    return { ok: false, error: "EmptyRatios" };
  }
  let totalRatio = 0n;
  for (const r of ratios) {
    if (!isI64(r)) {
      return { ok: false, error: "Overflow" };
    }
    if (r < 0n) {
      return { ok: false, error: "NegativeRatio" };
    }
    totalRatio += r;
  }
  if (totalRatio === 0n) {
    return { ok: false, error: "ZeroRatioSum" };
  }

  const neg = money.amount < 0n;
  const absTotal = neg ? -money.amount : money.amount;
  const shares: bigint[] = [];
  const remainders: Array<{ readonly rem: bigint; readonly idx: number }> = [];
  let allocatedAbs = 0n;

  for (let i = 0; i < ratios.length; i += 1) {
    const r = ratios[i];
    if (r === undefined) continue;
    const prod = absTotal * r;
    const q = prod / totalRatio;
    const rem = prod % totalRatio;
    shares.push(q);
    remainders.push({ rem, idx: i });
    allocatedAbs += q;
  }

  const leftover = Number(absTotal - allocatedAbs);
  remainders.sort((a, b) => {
    if (b.rem > a.rem) return 1;
    if (b.rem < a.rem) return -1;
    return a.idx - b.idx;
  });

  for (let i = 0; i < leftover; i += 1) {
    const entry = remainders[i];
    if (entry === undefined) break;
    const cur = shares[entry.idx];
    if (cur !== undefined) {
      shares[entry.idx] = cur + 1n;
    }
  }

  const out: Money[] = [];
  for (const s of shares) {
    const signed = neg ? -s : s;
    if (!isI64(signed)) {
      return { ok: false, error: "Overflow" };
    }
    out.push({ amount: signed, currency: { ...money.currency } });
  }
  return { ok: true, value: out };
}

export function formatMoney(money: Money): string {
  const neg = money.amount < 0n;
  const abs = neg ? -money.amount : money.amount;
  const prefix = neg ? "-" : "";
  if (money.currency.minorUnits === 0) {
    return `${prefix}${money.currency.code} ${abs}`;
  }
  const scale = 10n ** BigInt(money.currency.minorUnits);
  const major = abs / scale;
  const minor = abs % scale;
  const minorStr = minor.toString().padStart(money.currency.minorUnits, "0");
  return `${prefix}${money.currency.code} ${major}.${minorStr}`;
}

export function parseMoney(input: string, minorUnits: number): Result<Money, MoneyError> {
  if (!Number.isInteger(minorUnits) || minorUnits < 0 || minorUnits > 6) {
    return { ok: false, error: "InvalidScale" };
  }
  const neg = input.startsWith("-");
  const rest = neg ? input.slice(1) : input;
  const spaceIdx = rest.indexOf(" ");
  if (spaceIdx === -1) {
    return { ok: false, error: "InvalidFormat" };
  }
  const code = rest.slice(0, spaceIdx);
  const numStr = rest.slice(spaceIdx + 1);
  const currency: Currency = { code, minorUnits };
  const valid = validateCurrency(currency);
  if (!valid.ok) return valid;
  if (numStr.length === 0) {
    return { ok: false, error: "InvalidFormat" };
  }

  let absAmount: bigint;
  if (minorUnits === 0) {
    if (!allDigits(numStr)) {
      return { ok: false, error: "InvalidFormat" };
    }
    absAmount = BigInt(numStr);
  } else {
    const dotIdx = numStr.indexOf(".");
    if (dotIdx === -1 || numStr.indexOf(".", dotIdx + 1) !== -1) {
      return { ok: false, error: "InvalidFormat" };
    }
    const majS = numStr.slice(0, dotIdx);
    const minS = numStr.slice(dotIdx + 1);
    if (minS.length !== minorUnits || !allDigits(majS) || !allDigits(minS)) {
      return { ok: false, error: "InvalidFormat" };
    }
    const scale = 10n ** BigInt(minorUnits);
    absAmount = BigInt(majS) * scale + BigInt(minS);
  }

  const signed = neg ? -absAmount : absAmount;
  if (!isI64(signed)) {
    return { ok: false, error: "Overflow" };
  }
  return { ok: true, value: { amount: signed, currency } };
}
