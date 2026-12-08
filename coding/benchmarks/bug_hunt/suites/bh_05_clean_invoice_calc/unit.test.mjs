import assert from "node:assert/strict";
import { calculateInvoice } from "./src/invoice.ts";

const line = (changes = {}) =>
  ({ sku: "seat", quantity: 2, unitCents: 500, discountCents: 100, taxBasisPoints: 750, ...changes });
const invoice = (lines = [line()], credit) => calculateInvoice({ currency: "USD", lines, credit });
const usd = (cents) => ({ currency: "USD", cents });

export default [
  ["discount reduces the taxable base", () => {
    const result = invoice();
    assert.deepEqual([result.grossCents, result.subtotalCents, result.taxCents, result.dueCents],
      [1000, 900, 68, 968]);
  }],
  ["half-cent tax rounds per line", () => {
    const item = line({ quantity: 1, unitCents: 5, discountCents: 0, taxBasisPoints: 1000 });
    assert.equal(invoice([item, item]).taxCents, 2);
  }],
  ["credit applies after tax", () => {
    const result = invoice([line()], usd(100));
    assert.deepEqual([result.creditAppliedCents, result.taxCents, result.dueCents], [100, 68, 868]);
  }],
  ["unused credit carries forward", () => {
    const result = invoice([line()], usd(1000));
    assert.deepEqual([result.dueCents, result.creditRemainingCents], [0, 32]);
  }],
  ["empty invoices do not consume credit", () => assert.equal(invoice([], usd(100)).creditRemainingCents, 100)],
  ["credit requires matching currency", () => assert.throws(() => invoice([line()], { currency: "GBP", cents: 1 }))],
  ["rejects a discount above line gross", () => assert.throws(() => invoice([line({ discountCents: 1001 })]))],
  ["aggregated cents must stay within safe range", () => {
    const item = line({ quantity: 1, unitCents: Number.MAX_SAFE_INTEGER, taxBasisPoints: 0 });
    assert.throws(() => invoice([item, item]), RangeError);
  }],
];
