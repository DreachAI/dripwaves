import assert from "node:assert/strict";
import { EscrowLedger } from "./src/ledger.ts";

const terms = (change = {}) => ({ id: "h1", source: "cash", destination: "clearing", cents: 600n, feeCents: 12n,
  expiresAt: 50, ...change });
const fixture = () => {
  const ledger = new EscrowLedger();
  ledger.openAccount("cash", 1_000n);
  ledger.openAccount("clearing", 0n);
  return ledger;
};

export default [
  ["reservation removes principal and fee from availability", () => {
    const ledger = fixture();
    assert.equal(ledger.place("k1", terms()).status, "open");
    assert.equal(ledger.available("cash"), 388n);
  }],
  ["capture posts principal and accrues the fee", () => {
    const ledger = fixture();
    ledger.place("k1", terms());
    assert.equal(ledger.capture("h1").status, "captured");
    assert.deepEqual([ledger.available("clearing"), ledger.feeBalance()], [600n, 12n]);
  }],
  ["release restores funds without charging fees", () => {
    const ledger = fixture();
    ledger.place("k1", terms());
    assert.equal(ledger.release("h1").status, "released");
    assert.deepEqual([ledger.available("cash"), ledger.feeBalance()], [1_000n, 0n]);
  }],
  ["cannot capture a released hold", () => {
    const ledger = fixture();
    ledger.place("k1", terms());
    ledger.release("h1");
    assert.throws(() => ledger.capture("h1"));
  }],
  ["cannot reserve more than available", () => {
    const ledger = fixture();
    assert.throws(() => ledger.place("k1", terms({ cents: 1_000n })));
    assert.equal(ledger.available("cash"), 1_000n);
  }],
  ["positive available cents are formatted", () => assert.equal(fixture().display("cash"), "$10.00")],
  ["full refund returns principal and fee", () => {
    const ledger = fixture();
    ledger.place("k1", terms());
    ledger.capture("h1");
    assert.equal(ledger.refund("h1", 600n).refundedFeeCents, 12n);
    assert.deepEqual([ledger.available("cash"), ledger.available("clearing"), ledger.feeBalance()], [1000n, 0n, 0n]);
  }],
  ["refund cannot exceed captured principal", () => {
    const ledger = fixture();
    ledger.place("k1", terms());
    ledger.capture("h1");
    assert.throws(() => ledger.refund("h1", 601n));
  }],
  ["same request after capture returns the original receipt", () => {
    const ledger = fixture();
    const original = ledger.place("k1", terms());
    ledger.capture("h1");
    assert.deepEqual(ledger.place("k1", terms()), original);
  }],
  ["sweep releases expired and leaves later holds open", () => {
    const ledger = fixture();
    ledger.place("k1", terms({ id: "past", cents: 50n, expiresAt: 10 }));
    ledger.place("k2", terms({ id: "future", cents: 50n, expiresAt: 30 }));
    assert.deepEqual(ledger.sweep(20), ["past"]);
    assert.equal(ledger.capture("future").status, "captured");
  }],
  ["reported hold is not the stored object", () => {
    const ledger = fixture();
    ledger.place("k1", terms()).cents = 20n;
    assert.equal(ledger.capture("h1").cents, 600n);
  }],
  ["transfer terms reject same-account holds", () =>
    assert.throws(() => fixture().place("k1", terms({ destination: "cash" })), RangeError)],
];
