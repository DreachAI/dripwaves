import assert from "node:assert/strict";
import { prorate } from "./src/proration.ts";
import { invoice } from "./src/billing.ts";

export default [
  ["proration-rounding", () => {
    const cycle = { startDay: 0, endDay: 2 };
    assert.deepEqual(prorate(3n, cycle, 1), { throughChangeCents: 2n, afterChangeCents: 1n });
    assert.deepEqual(prorate(5n, cycle, 1), { throughChangeCents: 2n, afterChangeCents: 3n });
  }],
  ["over-credit", () => {
    const result = invoice("p", [{ description: "Seats", quantity: 1n, amountCents: 110n }],
      [{ reference: "credit", cents: 180n }]);
    assert.deepEqual([result.totalCents, result.creditAppliedCents, result.creditRemainingCents], [0n, 110n, 70n]);
  }],
  ["zero-quantity", () => {
    let result;
    assert.doesNotThrow(() => { result = invoice("p", [{ description: "Seats", quantity: 0n, amountCents: 0n }]); });
    assert.equal(result.lines[0].effectiveUnitCents, 0n);
  }],
];
