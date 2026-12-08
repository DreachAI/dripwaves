import { nonnegativeInteger, priceLine, toCents } from "./line.ts";
import type { InvoiceLine, PricedLine } from "./line.ts";

export type InvoiceCurrency = "USD" | "EUR" | "GBP";

export interface AccountCredit {
  readonly currency: InvoiceCurrency;
  readonly cents: number;
}

export interface InvoiceInput {
  readonly currency: InvoiceCurrency;
  readonly lines: readonly InvoiceLine[];
  readonly credit?: AccountCredit;
}

export interface InvoiceTotals {
  readonly currency: InvoiceCurrency;
  readonly lines: readonly PricedLine[];
  readonly grossCents: number;
  readonly discountCents: number;
  readonly subtotalCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
  readonly creditAppliedCents: number;
  readonly creditRemainingCents: number;
  readonly dueCents: number;
}

/** Round tax per line, then apply the account credit against the full invoice. */
export function calculateInvoice(input: InvoiceInput): InvoiceTotals {
  const { currency, credit } = input;
  if (credit && credit.currency !== currency) {
    throw new RangeError("credit currency must match invoice");
  }
  const available = nonnegativeInteger(credit?.cents ?? 0, "account credit");
  const lines = input.lines.map(priceLine);
  let gross = 0n;
  let discount = 0n;
  let subtotal = 0n;
  let tax = 0n;
  for (const line of lines) {
    gross += BigInt(line.grossCents);
    discount += BigInt(line.discountCents);
    subtotal += BigInt(line.netCents);
    tax += BigInt(line.taxCents);
  }
  const total = subtotal + tax;
  const applied = available < total ? available : total;
  return {
    currency,
    lines,
    grossCents: toCents(gross),
    discountCents: toCents(discount),
    subtotalCents: toCents(subtotal),
    taxCents: toCents(tax),
    totalCents: toCents(total),
    creditAppliedCents: toCents(applied),
    creditRemainingCents: toCents(available - applied),
    dueCents: toCents(total - applied),
  };
}
