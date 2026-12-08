import assert from "node:assert/strict";
import { add, format, money, split } from "./src/money.ts";
import { SettlementAccount } from "./src/holds.ts";

export default [
  ["credits are formatted with two fractional digits", () => assert.equal(format(money(305, "GBP")), "£3.05")],
  ["addition rejects mixed currencies", () => assert.throws(() => add(money(1, "EUR"), money(2, "USD")))],
  ["an even 25 percent split reconciles", () => assert.deepEqual(split(money(800, "USD"), 2500),
    [money(200, "USD"), money(600, "USD")])],
  ["invalid basis points are rejected", () => assert.throws(() => split(money(2, "USD"), 10001))],
  ["reserving funds reduces available but not settled", () => {
    const account = new SettlementAccount(money(500, "USD"));
    account.reserve("checkout", money(150, "USD"));
    assert.deepEqual([account.available().cents, account.settled().cents], [350, 500]);
  }],
  ["capture settles reserved funds once", () => {
    const account = new SettlementAccount(money(500, "USD"));
    account.reserve("checkout", money(150, "USD"));
    assert.equal(account.capture("checkout").state, "captured");
    assert.equal(account.settled().cents, 350);
    assert.throws(() => account.capture("checkout"));
  }],
  ["release restores availability", () => {
    const account = new SettlementAccount(money(500, "EUR"));
    account.reserve("checkout", money(150, "EUR"));
    assert.equal(account.release("checkout").state, "released");
    assert.equal(account.available().cents, 500);
  }],
  ["credit permits a later hold above the opening balance", () => {
    const account = new SettlementAccount(money(500, "EUR"));
    account.credit(money(100, "EUR"));
    assert.equal(account.reserve("checkout", money(600, "EUR")).state, "reserved");
  }],
];
