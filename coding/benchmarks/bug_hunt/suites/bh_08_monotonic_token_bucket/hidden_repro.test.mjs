import assert from "node:assert/strict";
import { TokenBucket } from "./src/bucket.ts";

const rate = { capacity: 6n, tokensPerSecond: 3n };

export default [
  ["burst-capacity", () => {
    const bucket = new TokenBucket(rate, 0);
    bucket.take(1n, 0);
    assert.deepEqual(bucket.balance(2_000), { tokens: 6n, fractionalMillis: 0n });
  }],
  ["negative-consumption", () => {
    const bucket = new TokenBucket(rate, 0);
    bucket.take(3n, 0);
    assert.throws(() => bucket.take(-2n, 0), RangeError);
    assert.equal(bucket.balance(0).tokens, 3n);
  }],
  ["clock-rebase", () => {
    const bucket = new TokenBucket(rate, 1_000_000);
    bucket.take(6n, 1_000_000);
    assert.equal(bucket.balance(10).tokens, 0n);
    assert.equal(bucket.balance(1_010).tokens, 3n);
  }],
];
