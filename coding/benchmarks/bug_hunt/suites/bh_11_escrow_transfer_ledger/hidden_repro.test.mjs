import assert from "node:assert/strict";
import { EscrowLedger } from "./src/ledger.ts";

function fixture() {
  const ledger = new EscrowLedger();
  ledger.openAccount("a", 100n);
  ledger.openAccount("b", 0n);
  const terms = { id: "h", source: "a", destination: "b", cents: 4n, feeCents: 1n, expiresAt: 20 };
  ledger.place("key", terms);
  return { ledger, terms };
}

export default [
  ["double-release", () => {
    const { ledger } = fixture();
    ledger.release("h");
    ledger.release("h");
    assert.equal(ledger.available("a"), 100n);
  }],
  ["negative-display", () => {
    const { ledger } = fixture();
    ledger.openAccount("carried-deficit", -84n);
    assert.equal(ledger.display("carried-deficit"), "-$0.84");
  }],
  ["installment-fee", () => {
    const { ledger } = fixture();
    ledger.capture("h");
    assert.equal(ledger.refund("h", 2n).refundedFeeCents, 1n);
    const result = ledger.refund("h", 2n);
    assert.deepEqual([result.refundedFeeCents, ledger.feeBalance(), ledger.available("a")], [1n, 0n, 100n]);
  }],
  ["replay-digest", () => {
    const { ledger, terms } = fixture();
    assert.throws(() => ledger.place("key", { ...terms, cents: 5n }), RangeError);
    assert.equal(ledger.available("a"), 95n);
  }],
  ["inclusive-expiry", () => {
    const { ledger } = fixture();
    assert.deepEqual(ledger.sweep(20), ["h"]);
    assert.equal(ledger.available("a"), 100n);
  }],
];
