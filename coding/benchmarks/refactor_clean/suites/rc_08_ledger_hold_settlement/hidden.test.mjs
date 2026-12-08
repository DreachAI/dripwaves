import test from "node:test";
import assert from "node:assert/strict";
import { applyLedger, createLedger, getBalance } from "./src/index.ts";

test("replays stale CAS with the original receipt and does not alias its balance", () => {
  const cmd = {tenant: "__proto__", key: "x:🦀", expectedVersion: 0, operation: {kind: "credit", amount: 400}};
  const first = applyLedger(createLedger(), cmd);
  first.receipt.balance.available = 1;
  const second = applyLedger(first.ledger, {...cmd, key: "other", expectedVersion: 1});
  const replay = applyLedger(second.ledger, cmd);
  assert.equal(replay.ledger, second.ledger);
  assert.equal(replay.replayed, true);
  assert.equal(replay.receipt.balance.available, 400);
  assert.deepEqual(applyLedger(second.ledger, {...cmd, operation: {kind: "credit", amount: 401}}), {ok: false, code: "CONFLICT"});
  assert.equal(applyLedger(second.ledger, {...cmd, tenant: "other"}).replayed, false);
});
test("failed holds do not consume a receipt or a version; release refunds fee and principal", () => {
  const setup = {tenant: "t", key: "credit", expectedVersion: 0, operation: {kind: "credit", amount: 9}};
  const {ledger} = applyLedger(createLedger(), setup);
  const cmd = {...setup, key: "hold", expectedVersion: 1, operation: {kind: "hold", hold: "x", amount: 8}};
  assert.equal(applyLedger(ledger, cmd).code, "FUNDS");
  assert.equal(applyLedger(ledger, {...cmd, operation: {...cmd.operation, amount: -0}}).code, "BAD_AMOUNT");
  const held = applyLedger(ledger, {...cmd, operation: {...cmd.operation, amount: 7}});
  assert.equal(held.receipt.balance.available, 0);
  const released = applyLedger(held.ledger, {...cmd, key: "release", expectedVersion: 2, operation: {kind: "release", hold: "x"}});
  assert.deepEqual(getBalance(released.ledger, "t"), {available: 9, reserved: 0, fees: 0, version: 3});
});
test("credit refuses aggregate overflow even while funds are reserved", () => {
  const cmd = {tenant: "t", expectedVersion: 0, key: "c", operation: {kind: "credit", amount: Number.MAX_SAFE_INTEGER}};
  const {ledger} = applyLedger(createLedger(), cmd);
  const held = applyLedger(ledger, {...cmd, key: "h", expectedVersion: 1, operation: {kind: "hold", hold: "h", amount: 1}});
  const overflow = applyLedger(held.ledger, {...cmd, key: "extra", expectedVersion: 2, operation: {kind: "credit", amount: 1}});
  assert.deepEqual(overflow, {ok: false, code: "OVERFLOW"});
});
