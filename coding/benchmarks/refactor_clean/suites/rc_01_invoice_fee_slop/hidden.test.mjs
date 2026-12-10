import test from "node:test";
import assert from "node:assert/strict";
import { quoteInvoice } from "./src/index.ts";

test("caps before discounting a JPY credit, with no decimal digits", () => {
  assert.deepEqual(quoteInvoice({currency: "JPY", channel: "wire", subtotal: -300000, preferred: true}),
    {fee: -240, total: -300240, feeDisplay: "-¥240", totalDisplay: "-¥300240"});
});
test("rounds half up on magnitude and never emits negative zero", () => {
  assert.equal(quoteInvoice({currency: "EUR", channel: "wire", subtotal: -125}).fee, -1);
  assert.equal(quoteInvoice({currency: "EUR", channel: "wire", subtotal: -124}).fee, 0);
  assert.equal(quoteInvoice({currency: "USD", channel: "card", subtotal: -0}).total, 0);
});
test("validates invalid amounts and prototype-like names in fixed order", () => {
  assert.throws(() => quoteInvoice({currency: "constructor", channel: "toString", subtotal: Infinity}), {message: "BAD_SUBTOTAL"});
  assert.throws(() => quoteInvoice({currency: "constructor", channel: "toString", subtotal: 0}), {message: "BAD_CURRENCY"});
  assert.throws(() => quoteInvoice({currency: "USD", channel: "toString", subtotal: 0}), {message: "BAD_CHANNEL"});
});
