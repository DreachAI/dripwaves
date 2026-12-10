import { FeeStrategyFactory } from "./strategies.ts";
import { presentQuote } from "./presentation.ts";
import { toContext } from "./types.ts";
import type { FeeRequestContext, Invoice, Quote } from "./types.ts";
export type { Channel, Currency, Invoice, Quote } from "./types.ts";

function price(context: FeeRequestContext, factory: FeeStrategyFactory): number {
  const { invoice, magnitude, isCredit } = context;
  const strategy = factory.get(invoice.channel);
  if (magnitude === 0) {
    return 0;
  }
  let fee = strategy.calculate(magnitude, invoice.currency);
  if (invoice.preferred === true) {
    fee = Math.floor(fee / 2);
  }
  if (isCredit && fee !== 0) {
    return -fee;
  }
  return fee;
}
export function quoteInvoice(invoice: Invoice): Quote {
  const context = toContext(invoice);
  const factory = new FeeStrategyFactory();
  const netFee = price(context, factory);
  const total = invoice.subtotal + netFee;
  return presentQuote(netFee, total, invoice.currency);
}
