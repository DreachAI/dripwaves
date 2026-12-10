export type Currency = "USD" | "EUR" | "JPY";
export type Channel = "card" | "wire" | "wallet";
export type Invoice = {
  currency: Currency;
  channel: Channel;
  subtotal: number;
  preferred?: boolean;
};
export type Quote = {
  fee: number;
  total: number;
  feeDisplay: string;
  totalDisplay: string;
};
export interface FeeStrategy {
  calculate(magnitude: number, currency: Currency): number;
}
export type FeeRequestContext = {
  invoice: Invoice;
  magnitude: number;
  isCredit: boolean;
};
export function toContext(invoice: Invoice): FeeRequestContext {
  if (!Number.isSafeInteger(invoice.subtotal) || Math.abs(invoice.subtotal) > 10_000_000_000) {
    throw new RangeError("BAD_SUBTOTAL");
  }
  const { currency } = invoice;
  if (currency !== "USD" && currency !== "EUR" && currency !== "JPY") {
    throw new RangeError("BAD_CURRENCY");
  }
  return {
    invoice: invoice,
    magnitude: Math.abs(invoice.subtotal),
    isCredit: invoice.subtotal < 0,
  };
}
