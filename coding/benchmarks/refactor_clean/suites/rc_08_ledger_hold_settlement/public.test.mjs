import test from "node:test";
import assert from "node:assert/strict";
import { applyLedger, createLedger, getBalance } from "./src/index.ts";

const apply = (ledger, key, expectedVersion, operation) =>
  applyLedger(ledger, {tenant: "t", key, expectedVersion, operation});
test("funds and settles a hold in integer minor units", () => {
  const funded = apply(createLedger(), "credit", 0, {kind: "credit", amount: 500});
  const held = apply(funded.ledger, "hold", 1, {kind: "hold", hold: "h", amount: 250});
  assert.deepEqual(held.receipt.balance, {available: 247, reserved: 253, fees: 0, version: 2});
  const settled = apply(held.ledger, "settle", 2, {kind: "settle", hold: "h"});
  assert.deepEqual(settled.receipt.balance, {available: 247, reserved: 0, fees: 3, version: 3});
  assert.equal(getBalance(funded.ledger, "t").available, 500);
});
test("version rejection leaves the original ledger unchanged", () => {
  const ledger = createLedger();
  assert.deepEqual(apply(ledger, "credit", 1, {kind: "credit", amount: 5}), {ok: false, code: "VERSION"});
  assert.equal(getBalance(ledger, "t").version, 0);
});
