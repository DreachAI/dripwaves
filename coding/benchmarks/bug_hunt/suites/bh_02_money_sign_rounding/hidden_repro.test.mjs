import assert from "node:assert/strict";
import { format, money, split } from "./src/money.ts";
import { SettlementAccount } from "./src/holds.ts";

export default [
  ["sign", () => assert.equal(format(money(-105, "USD")), "-$1.05")],
  ["half-cent", () => {
    assert.deepEqual(split(money(5, "EUR"), 5000), [money(3, "EUR"), money(2, "EUR")]);
    assert.deepEqual(split(money(-5, "EUR"), 5000), [money(-3, "EUR"), money(-2, "EUR")]);
  }],
  ["zero-hold", () => {
    const account = new SettlementAccount(money(250, "GBP"));
    assert.throws(() => account.reserve("cart", money(0, "GBP")), RangeError);
    assert.equal(account.reserve("cart", money(1, "GBP")).state, "reserved");
  }],
];
