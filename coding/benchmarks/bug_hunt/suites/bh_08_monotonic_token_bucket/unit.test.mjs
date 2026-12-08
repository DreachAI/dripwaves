import assert from "node:assert/strict";
import { TokenBucket } from "./src/bucket.ts";
import { LanePlanner } from "./src/planner.ts";

const rate = { capacity: 5n, tokensPerSecond: 2n };

export default [
  ["new bucket starts full", () => assert.equal(new TokenBucket(rate, 0).balance(0).tokens, 5n)],
  ["successful withdrawal reduces balance", () => assert.equal(new TokenBucket(rate, 0).take(2n, 0).tokens, 3n)],
  ["overdraft is refused", () => assert.equal(new TokenBucket(rate, 0).take(6n, 0).accepted, false)],
  ["fractional refill is retained across reads", () => {
    const bucket = new TokenBucket(rate, 0);
    bucket.take(5n, 0);
    assert.deepEqual(bucket.balance(250), { tokens: 0n, fractionalMillis: 500n });
    assert.equal(bucket.balance(500).tokens, 1n);
  }],
  ["a depleted bucket can recover its whole burst", () => {
    const bucket = new TokenBucket(rate, 0);
    bucket.take(5n, 0);
    assert.equal(bucket.balance(10_000).tokens, 5n);
  }],
  ["zero refill lane does not accrue tokens", () => {
    const bucket = new TokenBucket({ ...rate, tokensPerSecond: 0n }, 0);
    bucket.take(1n, 0);
    assert.equal(bucket.balance(1_000).tokens, 4n);
  }],
  ["planning consumes only the selected lane", () => {
    const planner = new LanePlanner(() => 0, [{ name: "short", rate }, { name: "bulk", rate }]);
    planner.plan("short", 2n);
    assert.equal(planner.available("bulk").tokens, 5n);
  }],
  ["removing a lane forgets its balance", () => {
    const planner = new LanePlanner(() => 0, [{ name: "bulk", rate }]);
    planner.plan("bulk", 4n);
    planner.remove("bulk");
    planner.add({ name: "bulk", rate });
    assert.equal(planner.available("bulk").tokens, 5n);
  }],
];
