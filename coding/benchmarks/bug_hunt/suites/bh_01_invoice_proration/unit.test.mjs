import assert from "node:assert/strict";
import { prorate } from "./src/proration.ts";
import { changeLines, invoice } from "./src/billing.ts";

const cycle = { startDay: 0, endDay: 30 };
const line = { description: "Support", quantity: 2n, amountCents: 300n };
const credit = (cents) => ({ reference: "cm-1", cents });

export default [
  ["integer split reconciles through and after change", () => assert.deepEqual(prorate(300n, cycle, 10),
    { throughChangeCents: 100n, afterChangeCents: 200n })],
  ["cutover at the end allocates everything to prior period", () =>
    assert.equal(prorate(301n, cycle, 30).throughChangeCents, 301n)],
  ["rejects cutover outside service cycle", () => assert.throws(() => prorate(100n, cycle, 31), RangeError)],
  ["seat changes price both service segments", () => {
    const rows = changeLines(3000n, cycle, { beforeSeats: 2n, afterSeats: 3n, changeDay: 10 });
    assert.deepEqual(rows.map((row) => row.amountCents), [2000n, 6000n]);
  }],
  ["summary derives a unit price", () => assert.equal(invoice("i1", [line]).lines[0].effectiveUnitCents, 150n)],
  ["valid credit reduces payable total", () => assert.equal(invoice("i1", [line], [credit(100n)]).totalCents, 200n)],
  ["credit memo reference is unique", () => assert.throws(() => invoice("i1", [line], [credit(2n), credit(1n)]))],
  ["negative quantity is rejected", () => assert.throws(() => invoice("i1", [{ ...line, quantity: -1n }]))],
];
