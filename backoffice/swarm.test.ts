import assert from "node:assert/strict";
import { test } from "node:test";
import { Random, ratio, splitMix64, ZipfianShuffled } from "./swarm.ts";

test("both generators give their published first numbers", () => {
  const mix = splitMix64(1234567n), rng = new Random([1n, 2n, 3n, 4n]);
  assert.deepEqual([mix(), mix(), mix()], [6457827717110365317n, 3203168211198807973n, 9817491932198370423n]);
  assert.deepEqual([rng.next(), rng.next(), rng.next(), rng.next()], [41943041n, 58720359n, 3588806011781223n, 3591011842654386n]);
});
test("draws stay in range, are fair, and repeat for one seed", () => {
  const rng = new Random(7n), seen = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 60_000; i++) seen[rng.int(1, 6) - 1]!++;
  for (const n of seen) assert.ok(Math.abs(n - 10_000) < 400, String(seen));
  const one = new Random(9n), two = new Random(9n);
  assert.deepEqual(one.shuffle([1, 2, 3, 4, 5]), two.shuffle([1, 2, 3, 4, 5]));
  let hits = 0;
  for (let i = 0; i < 30_000; i++) hits += Number(rng.chance(ratio(1, 3)));
  assert.ok(Math.abs(hits - 10_000) < 400, String(hits));
  assert.throws(() => ratio(3, 2));
});
test("a combination has exactly k members and every member gets its turn", () => {
  const rng = new Random(11n), list = ["a", "b", "c", "d", "e"], times = new Map<string, number>();
  for (let i = 0; i < 10_000; i++) {
    const some = rng.combination(list, 2);
    assert.equal(new Set(some).size, 2);
    for (const x of some) times.set(x, (times.get(x) ?? 0) + 1);
  }
  for (const n of times.values()) assert.ok(Math.abs(n - 4_000) < 300, String([...times]));
});
test("a few accounts take most of the traffic", () => {
  const rng = new Random(13n), zipf = new ZipfianShuffled(rng, ["a", "b", "c", "d", "e", "f"]), times = new Map<string, number>();
  for (let i = 0; i < 10_000; i++) { const x = zipf.draw(rng)!; times.set(x, (times.get(x) ?? 0) + 1); }
  const counts = zipf.ranked.map((x) => times.get(x) ?? 0);
  assert.ok(counts[0]! > 3_700 && counts[0]! > 1.7 * counts[1]! && counts[1]! > counts[3]!, String(counts));
  assert.equal(zipf.draw(rng, () => false), undefined);
});
