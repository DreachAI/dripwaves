import assert from "node:assert/strict";
import { ReceiptLedger } from "./src/ledger.ts";

const cmd = (requestKey = "command-1") => ({ requestKey, action: "rebuild summary" });
const usage = (requestKey = "usage-1", meter = "minutes") => ({ requestKey, meter, units: 3n, unitCents: 7n });

export default [
  ["command receipt has no charge", () => assert.equal(new ReceiptLedger().recordCommand(cmd()).detail.cents, 0n)],
  ["usage price multiplies units by cents", () => assert.equal(new ReceiptLedger().recordUsage(usage()).detail.cents, 21n)],
  ["usage replay does not add another charge", () => {
    const ledger = new ReceiptLedger();
    assert.deepEqual(ledger.recordUsage(usage()), ledger.recordUsage(usage()));
    assert.equal(ledger.report().charges, 1);
  }],
  ["report summarizes charges by meter", () => {
    const ledger = new ReceiptLedger();
    ledger.recordUsage(usage("one"));
    ledger.recordUsage(usage("two"));
    ledger.recordUsage(usage("three", "exports"));
    assert.deepEqual(ledger.report().meters, [{ meter: "minutes", cents: 42n, units: 6n },
      { meter: "exports", cents: 21n, units: 3n }]);
  }],
  ["commands and charges have journal sequence numbers", () => {
    const ledger = new ReceiptLedger();
    ledger.recordCommand(cmd());
    ledger.recordUsage(usage());
    assert.deepEqual(ledger.history(1).map((receipt) => receipt.sequence), [2]);
  }],
  ["invalid usage does not append a receipt", () => {
    const ledger = new ReceiptLedger();
    assert.throws(() => ledger.recordUsage({ ...usage(), units: -1n }), RangeError);
    assert.equal(ledger.history().length, 0);
  }],
  ["fresh receipt mutation does not change the charge", () => {
    const ledger = new ReceiptLedger();
    ledger.recordUsage(usage()).detail.cents = 123n;
    assert.equal(ledger.report().billableCents, 21n);
  }],
  ["zero-price usage is still recorded", () => {
    const ledger = new ReceiptLedger();
    ledger.recordUsage({ ...usage(), unitCents: 0n });
    assert.equal(ledger.report().charges, 1);
  }],
];
