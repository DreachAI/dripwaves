import test from "node:test";
import assert from "node:assert/strict";
import { quoteInvoice } from "./src/index.ts";

test("quotes a USD card charge in minor units", () => {
  assert.deepEqual(quoteInvoice({currency: "USD", channel: "card", subtotal: 2000}),
    {fee: 85, total: 2085, feeDisplay: "$0.85", totalDisplay: "$20.85"});
});
test("discounts a preferred wallet customer", () => {
  assert.equal(quoteInvoice({currency: "EUR", channel: "wallet", subtotal: 1200, preferred: true}).fee, 9);
});
