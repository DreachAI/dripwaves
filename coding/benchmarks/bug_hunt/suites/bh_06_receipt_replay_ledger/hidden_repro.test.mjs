import assert from "node:assert/strict";
import { ReceiptLedger } from "./src/ledger.ts";

const usage = (requestKey, units = 1n) => ({ requestKey, meter: "pages", units, unitCents: 9n });

export default [
  ["receipt-namespace", () => {
    const ledger = new ReceiptLedger();
    ledger.recordCommand({ requestKey: "shared", action: "render" });
    const receipt = ledger.recordUsage(usage("shared"));
    assert.deepEqual([receipt.kind, ledger.report().billableCents], ["usage", 9n]);
  }],
  ["blank-request-key", () => {
    const ledger = new ReceiptLedger();
    for (const key of ["", "", "  ", "  "]) ledger.recordUsage(usage(key));
    assert.deepEqual([ledger.report().charges, ledger.report().billableCents], [4, 36n]);
  }],
  ["mutable-replay", () => {
    const ledger = new ReceiptLedger();
    ledger.recordUsage(usage("metered", 5n));
    const replay = ledger.recordUsage(usage("metered", 5n));
    replay.detail.cents = 1n;
    assert.equal(ledger.recordUsage(usage("metered", 5n)).detail.cents, 45n);
    assert.equal(ledger.report().billableCents, 45n);
  }],
];
