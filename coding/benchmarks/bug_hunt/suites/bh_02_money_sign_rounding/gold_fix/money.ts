export type Currency = "USD" | "EUR" | "GBP";

export interface Money {
  readonly cents: number;
  readonly currency: Currency;
}

const symbols: Record<Currency, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
};

export function money(cents: number, currency: Currency): Money {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError("amount must be safe integer cents");
  }
  return { cents: cents === 0 ? 0 : cents, currency };
}

export function add(left: Money, right: Money): Money {
  if (left.currency !== right.currency) {
    throw new RangeError("currency mismatch");
  }
  return money(left.cents + right.cents, left.currency);
}

export function format(amount: Money): string {
  const cents = BigInt(amount.cents < 0 ? -amount.cents : amount.cents);
  const whole = cents / 100n;
  const fraction = String(cents % 100n).padStart(2, "0");
  const sign = amount.cents < 0 ? "-" : "";
  return `${sign}${symbols[amount.currency]}${whole}.${fraction}`;
}

/** Apportion integer cents; ties in the primary share round away from zero. */
export function split(amount: Money, primaryBasisPoints: number): readonly [Money, Money] {
  if (!Number.isInteger(primaryBasisPoints) || primaryBasisPoints < 0 || primaryBasisPoints > 10_000) {
    throw new RangeError("invalid basis points");
  }
  const total = BigInt(amount.cents);
  const magnitude = total < 0n ? -total : total;
  const weighted = magnitude * BigInt(primaryBasisPoints);
  const primary = (total < 0n ? -1n : 1n) * ((weighted + 5_000n) / 10_000n);
  return [money(Number(primary), amount.currency), money(Number(total - primary), amount.currency)];
}
