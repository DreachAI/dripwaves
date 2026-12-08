import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { parseCron, matchesTimestamp, nextAfter } = await import(target);

function utc(y, m, d, hh = 0, mm = 0, ss = 0) {
  return BigInt(Math.floor(Date.UTC(y, m - 1, d, hh, mm, ss) / 1000));
}

function mustParse(expr) {
  const res = parseCron(expr);
  if (!res.ok) assert.fail(`expected ok cron for "${expr}", got error ${String(res.error)}`);
  return res.value;
}

function mustNext(expr, from) {
  const sched = mustParse(expr);
  const res = nextAfter(sched, from);
  if (!res.ok) assert.fail(`expected ok nextAfter for "${expr}", got error ${String(res.error)}`);
  return res.value;
}

test("every 5 minutes advances strictly past current timestamp including sub-minute seconds", () => {
  assert.equal(mustNext("*/5 * * * *", utc(2025, 1, 1, 0, 0, 0)), utc(2025, 1, 1, 0, 5, 0));
  assert.equal(mustNext("*/5 * * * *", utc(2025, 1, 1, 0, 4, 59)), utc(2025, 1, 1, 0, 5, 0));
  assert.equal(mustNext("*/5 * * * *", utc(2025, 1, 1, 0, 5, 1)), utc(2025, 1, 1, 0, 10, 0));
});

test("named weekdays MON-FRI skip Saturday and Sunday", () => {
  // 2025-01-03 is Friday
  const friMorning = utc(2025, 1, 3, 9, 0, 0);
  // Next 09:00 MON-FRI is Monday 2025-01-06
  assert.equal(mustNext("0 9 * * MON-FRI", friMorning), utc(2025, 1, 6, 9, 0, 0));
});

test("DOW 7 is treated identically to 0 (Sunday)", () => {
  // 2025-01-05 is Sunday
  const sat = utc(2025, 1, 4, 12, 0, 0);
  assert.equal(mustNext("0 8 * * 7", sat), utc(2025, 1, 5, 8, 0, 0));
  assert.equal(mustNext("0 8 * * 0", sat), utc(2025, 1, 5, 8, 0, 0));
  assert.equal(mustNext("0 8 * * sun", sat), utc(2025, 1, 5, 8, 0, 0));
});

test("named months JAN-DEC are case-insensitive", () => {
  const sched = mustParse("30 14 15 mar,Oct *");
  assert.equal(nextAfter(sched, utc(2025, 1, 1, 0, 0, 0)).value, utc(2025, 3, 15, 14, 30, 0));
  assert.equal(nextAfter(sched, utc(2025, 3, 15, 14, 30, 0)).value, utc(2025, 10, 15, 14, 30, 0));
});

test("Vixie DOM/DOW OR semantics when both fields are restricted", () => {
  // 15th of month OR Monday at 00:00
  // 2025-01-13 is Monday; 2025-01-15 is Wednesday
  const sched = mustParse("0 0 15 * MON");
  assert.equal(sched.domWildcard, false);
  assert.equal(sched.dowWildcard, false);
  assert.equal(nextAfter(sched, utc(2025, 1, 12, 0, 0, 0)).value, utc(2025, 1, 13, 0, 0, 0));
  assert.equal(nextAfter(sched, utc(2025, 1, 13, 0, 0, 0)).value, utc(2025, 1, 15, 0, 0, 0));
});

test("step with wildcard (*/2) on DOM is restricted, activating Vixie OR with DOW", () => {
  // DOM="*/2" is NOT "*", DOW="SUN": matches odd DOMs (1,3,5,...) OR Sunday!
  // 2025-01-02 is Thursday (even DOM, not Sunday -> no match)
  // 2025-01-03 is Friday (DOM=3 matches)
  // 2025-01-04 is Saturday (DOM=4 -> no)
  // 2025-01-05 is Sunday (DOM=5 and SUN -> matches)
  const sched = mustParse("0 0 */2 * SUN");
  assert.equal(sched.domWildcard, false);
  assert.equal(nextAfter(sched, utc(2025, 1, 1, 0, 0, 0)).value, utc(2025, 1, 3, 0, 0, 0));
});

test("handles Feb 29 leap year jump across 4 years", () => {
  const from = utc(2024, 2, 29, 0, 0, 0);
  assert.equal(mustNext("0 0 29 2 *", from), utc(2028, 2, 29, 0, 0, 0));
});

test("handles non-leap century year 2100 (2096 -> 2104)", () => {
  const from = utc(2096, 2, 29, 0, 0, 0);
  assert.equal(mustNext("0 0 29 2 *", from), utc(2104, 2, 29, 0, 0, 0));
});

test("returns NoMatchingDate for impossible dates like Feb 30 or Apr 31", () => {
  assert.deepEqual(nextAfter(mustParse("0 0 30 2 *"), utc(2025, 1, 1)), {
    ok: false,
    error: "NoMatchingDate",
  });
  assert.deepEqual(nextAfter(mustParse("0 0 31 4 *"), utc(2025, 1, 1)), {
    ok: false,
    error: "NoMatchingDate",
  });
});

test("handles year rollover on Dec 31 23:59", () => {
  assert.equal(mustNext("0 0 1 1 *", utc(2025, 12, 31, 23, 59, 0)), utc(2026, 1, 1, 0, 0, 0));
});

test("supports N/step starting from offset N to field max", () => {
  // 10/20 in minutes -> 10, 30, 50
  const sched = mustParse("10/20 * * * *");
  assert.equal(nextAfter(sched, utc(2025, 1, 1, 0, 0)).value, utc(2025, 1, 1, 0, 10));
  assert.equal(nextAfter(sched, utc(2025, 1, 1, 0, 10)).value, utc(2025, 1, 1, 0, 30));
  assert.equal(nextAfter(sched, utc(2025, 1, 1, 0, 30)).value, utc(2025, 1, 1, 0, 50));
  assert.equal(nextAfter(sched, utc(2025, 1, 1, 0, 50)).value, utc(2025, 1, 1, 1, 10));
});

test("supports N-M/step range with step", () => {
  const sched = mustParse("0 9-17/2 * * *"); // 9, 11, 13, 15, 17
  assert.equal(nextAfter(sched, utc(2025, 1, 1, 8, 59)).value, utc(2025, 1, 1, 9, 0));
  assert.equal(nextAfter(sched, utc(2025, 1, 1, 9, 0)).value, utc(2025, 1, 1, 11, 0));
  assert.equal(nextAfter(sched, utc(2025, 1, 1, 17, 0)).value, utc(2025, 1, 2, 9, 0));
});

test("matchesTimestamp checks exact minute alignment and all fields", () => {
  const sched = mustParse("15 10 * * *");
  assert.equal(matchesTimestamp(sched, utc(2025, 6, 10, 10, 15, 0)), true);
  assert.equal(matchesTimestamp(sched, utc(2025, 6, 10, 10, 15, 1)), false);
  assert.equal(matchesTimestamp(sched, utc(2025, 6, 10, 10, 16, 0)), false);
});

test("handles negative epoch timestamps before 1970-01-01", () => {
  const beforeEpoch = utc(1969, 12, 31, 23, 55, 30); // -270n
  assert.equal(mustNext("0 0 1 1 *", beforeEpoch), 0n);
  assert.equal(matchesTimestamp(mustParse("0 0 1 1 *"), 0n), true);
});

test("rejects malformed cron expressions with exact error codes", () => {
  assert.deepEqual(parseCron("* * * *"), { ok: false, error: "WrongFieldCount" });
  assert.deepEqual(parseCron("* * * * * *"), { ok: false, error: "WrongFieldCount" });
  assert.deepEqual(parseCron("60 * * * *"), { ok: false, error: "OutOfRange" });
  assert.deepEqual(parseCron("* 24 * * *"), { ok: false, error: "OutOfRange" });
  assert.deepEqual(parseCron("* * 0 * *"), { ok: false, error: "OutOfRange" });
  assert.deepEqual(parseCron("* * * 13 *"), { ok: false, error: "OutOfRange" });
  assert.deepEqual(parseCron("* * * * 8"), { ok: false, error: "OutOfRange" });
  assert.deepEqual(parseCron("10-5 * * * *"), { ok: false, error: "InvalidRange" });
  assert.deepEqual(parseCron("*/0 * * * *"), { ok: false, error: "InvalidStep" });
  assert.deepEqual(parseCron("abc * * * *"), { ok: false, error: "InvalidNumber" });
  assert.deepEqual(parseCron("1,,2 * * * *"), { ok: false, error: "InvalidToken" });
});

test("skips months with fewer than 31 days when DOM=31", () => {
  // Starting Jan 31 -> skips Feb, lands on Mar 31; after Mar 31 -> skips Apr, lands on May 31
  const sched = mustParse("0 12 31 * *");
  assert.equal(nextAfter(sched, utc(2025, 1, 31, 12, 0)).value, utc(2025, 3, 31, 12, 0));
  assert.equal(nextAfter(sched, utc(2025, 3, 31, 12, 0)).value, utc(2025, 5, 31, 12, 0));
});
