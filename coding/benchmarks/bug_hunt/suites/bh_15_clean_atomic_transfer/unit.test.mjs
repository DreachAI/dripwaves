import assert from "node:assert/strict";
import { Transfers } from "./src/transfers.ts";

function fixture() {
  const bank = new Transfers();
  bank.open("w", "a", { balanceCents: 120n, currency: "USD" });
  bank.open("w", "b", { balanceCents: 100n, currency: "USD" });
  return bank;
}
const move = (overrides = {}) => ({ key: "once", source: "a", destination: "b", cents: 35n, ...overrides });
const balances = (bank) => ["a", "b"].map((id) => bank.balance("w", id).balanceCents);

export default [
  ["posts both balances and returns the result", async () => {
    const bank = fixture();
    const receipt = await bank.transfer("w", move());
    assert.deepEqual([receipt.sourceAfter, receipt.destinationAfter, ...balances(bank)], [85n, 135n, 85n, 135n]);
  }],
  ["rejecting overdraft leaves both accounts unchanged", async () => {
    const bank = fixture();
    await assert.rejects(bank.transfer("w", move({ cents: 121n })), /cover/);
    assert.deepEqual(balances(bank), [120n, 100n]);
  }],
  ["opposite simultaneous transfers make progress", async () => {
    const bank = fixture();
    await Promise.all([bank.transfer("w", move()),
      bank.transfer("w", move({ key: "back", source: "b", destination: "a", cents: 10n }))]);
    assert.deepEqual(balances(bank), [95n, 125n]);
  }],
  ["concurrent debits cannot both spend the same funds", async () => {
    const bank = fixture();
    bank.open("w", "c", { balanceCents: 0n, currency: "USD" });
    const outcomes = await Promise.allSettled([bank.transfer("w", move({ cents: 80n })),
      bank.transfer("w", move({ key: "other", destination: "c", cents: 80n }))]);
    assert.equal(outcomes.filter((item) => item.status === "fulfilled").length, 1);
    assert.equal(bank.balance("w", "a").balanceCents, 40n);
  }],
  ["concurrent replays do not post twice", async () => {
    const bank = fixture();
    const [first, second] = await Promise.all([bank.transfer("w", move()), bank.transfer("w", move())]);
    assert.deepEqual(first, second);
    assert.deepEqual(balances(bank), [85n, 135n]);
  }],
  ["a replay returns the original receipt after later transfers", async () => {
    const bank = fixture();
    const first = await bank.transfer("w", move());
    await bank.transfer("w", move({ key: "two" }));
    assert.deepEqual(await bank.transfer("w", move()), first);
  }],
  ["the same key cannot post a different transfer", async () => {
    const bank = fixture();
    await bank.transfer("w", move());
    await assert.rejects(bank.transfer("w", move({ cents: 10n })), /different transfer/);
    assert.deepEqual(balances(bank), [85n, 135n]);
  }],
  ["rejected transactions do not reserve their keys", async () => {
    const bank = fixture();
    await assert.rejects(bank.transfer("w", move({ cents: 150n })));
    assert.equal((await bank.transfer("w", move())).sourceAfter, 85n);
  }],
  ["receipts are independent across workspaces", async () => {
    const bank = fixture();
    bank.open("other", "a", { balanceCents: 90n, currency: "EUR" });
    bank.open("other", "b", { balanceCents: 15n, currency: "EUR" });
    await bank.transfer("other", move());
    assert.equal((await bank.transfer("w", move())).sourceAfter, 85n);
    assert.equal(bank.balance("other", "a").balanceCents, 55n);
  }],
  ["destination must be in the source workspace", async () => {
    const bank = fixture();
    bank.open("other", "c", { balanceCents: 0n, currency: "USD" });
    await assert.rejects(bank.transfer("w", move({ destination: "c" })), /unknown account/);
    assert.equal(bank.balance("other", "c").balanceCents, 0n);
  }],
  ["returned receipts cannot mutate stored retry results", async () => {
    const bank = fixture();
    const first = await bank.transfer("w", move());
    first.sourceAfter = 900n;
    assert.equal((await bank.transfer("w", move())).sourceAfter, 85n);
  }],
  ["different currencies do not post", async () => {
    const bank = fixture();
    bank.open("w", "c", { balanceCents: 0n, currency: "EUR" });
    await assert.rejects(bank.transfer("w", move({ destination: "c" })), /currency/);
    assert.deepEqual(balances(bank), [120n, 100n]);
  }],
];
