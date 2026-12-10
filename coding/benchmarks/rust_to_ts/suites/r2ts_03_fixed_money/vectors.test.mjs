import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const {
  createMoney,
  addMoney,
  subMoney,
  mulRatioBankers,
  allocate,
  formatMoney,
  parseMoney,
} = await import(target);

const USD = { code: "USD", minorUnits: 2 };
const JPY = { code: "JPY", minorUnits: 0 };
const MICROS = { code: "USD", minorUnits: 6 };

function must(res) {
  if (!res.ok) assert.fail(`expected ok, got error ${String(res.error)}`);
  return res.value;
}

test("validates currency code, scale, and i64 bounds", () => {
  assert.deepEqual(createMoney(100n, { code: "usd", minorUnits: 2 }), { ok: false, error: "InvalidCurrency" });
  assert.deepEqual(createMoney(100n, { code: "US", minorUnits: 2 }), { ok: false, error: "InvalidCurrency" });
  assert.deepEqual(createMoney(100n, { code: "USD", minorUnits: 7 }), { ok: false, error: "InvalidScale" });
  assert.deepEqual(createMoney(9223372036854775808n, USD), { ok: false, error: "Overflow" });
  assert.deepEqual(createMoney(-9223372036854775809n, USD), { ok: false, error: "Overflow" });
});

test("checked add and sub detect currency mismatch and i64 overflow", () => {
  const a = must(createMoney(9223372036854775807n, USD));
  const one = must(createMoney(1n, USD));
  const jpy = must(createMoney(1n, JPY));
  assert.deepEqual(addMoney(a, jpy), { ok: false, error: "CurrencyMismatch" });
  assert.deepEqual(addMoney(a, one), { ok: false, error: "Overflow" });
  const min = must(createMoney(-9223372036854775808n, USD));
  assert.deepEqual(subMoney(min, one), { ok: false, error: "Overflow" });
  assert.equal(must(addMoney(min, one)).amount, -9223372036854775807n);
});

test("banker's rounding rounds exact halves to nearest even (positive)", () => {
  const halfUpToEven = must(mulRatioBankers(must(createMoney(5n, USD)), 1n, 2n)); // 2.5 -> 2
  const halfToEvenOdd = must(mulRatioBankers(must(createMoney(7n, USD)), 1n, 2n)); // 3.5 -> 4
  const halfZero = must(mulRatioBankers(must(createMoney(1n, USD)), 1n, 2n)); // 0.5 -> 0
  const halfThree = must(mulRatioBankers(must(createMoney(3n, USD)), 1n, 2n)); // 1.5 -> 2
  assert.equal(halfUpToEven.amount, 2n);
  assert.equal(halfToEvenOdd.amount, 4n);
  assert.equal(halfZero.amount, 0n);
  assert.equal(halfThree.amount, 2n);
});

test("banker's rounding rounds exact halves to nearest even (negative)", () => {
  assert.equal(must(mulRatioBankers(must(createMoney(-5n, USD)), 1n, 2n)).amount, -2n);
  assert.equal(must(mulRatioBankers(must(createMoney(-7n, USD)), 1n, 2n)).amount, -4n);
  assert.equal(must(mulRatioBankers(must(createMoney(-1n, USD)), 1n, 2n)).amount, 0n);
  assert.equal(must(mulRatioBankers(must(createMoney(5n, USD)), 1n, -2n)).amount, -2n);
  assert.equal(must(mulRatioBankers(must(createMoney(-7n, USD)), -1n, 2n)).amount, 4n);
});

test("banker's rounding handles non-half fractions and division by zero", () => {
  assert.deepEqual(mulRatioBankers(must(createMoney(100n, USD)), 1n, 0n), {
    ok: false,
    error: "DivisionByZero",
  });
  assert.equal(must(mulRatioBankers(must(createMoney(100n, USD)), 1n, 3n)).amount, 33n);
  assert.equal(must(mulRatioBankers(must(createMoney(200n, USD)), 1n, 3n)).amount, 67n);
  assert.equal(must(mulRatioBankers(must(createMoney(-200n, USD)), 1n, 3n)).amount, -67n);
});

test("banker's rounding uses wide intermediate product without premature overflow", () => {
  const big = must(createMoney(4_000_000_000_000_000_000n, USD));
  // 4e18 * 3 / 4 = 3e18 (4e18 * 3 exceeds i64::MAX!)
  assert.equal(must(mulRatioBankers(big, 3n, 4n)).amount, 3_000_000_000_000_000_000n);
  assert.deepEqual(mulRatioBankers(big, 3n, 1n), { ok: false, error: "Overflow" });
});

test("allocate splits $1.00 across [1, 1, 1] without penny loss and breaks ties by index", () => {
  const m = must(createMoney(100n, USD));
  const parts = must(allocate(m, [1n, 1n, 1n]));
  assert.deepEqual(parts.map((p) => p.amount), [34n, 33n, 33n]);
});

test("allocate gives leftover pennies to largest remainder first", () => {
  // 100 across [1, 2, 5] -> sum=8:
  // idx 0: 100/8 = 12 rem 4
  // idx 1: 200/8 = 25 rem 0
  // idx 2: 500/8 = 62 rem 4
  // leftover = 1 -> tie rem=4 between idx 0 and idx 2 -> idx 0 wins -> [13, 25, 62]
  const parts = must(allocate(must(createMoney(100n, USD)), [1n, 2n, 5n]));
  assert.deepEqual(parts.map((p) => p.amount), [13n, 25n, 62n]);

  // 10 across [1, 3, 2] -> sum=6:
  // 10/6=1 r4, 30/6=5 r0, 20/6=3 r2 -> leftover=1 -> idx 0 gets +1 -> [2, 5, 3]
  const parts2 = must(allocate(must(createMoney(10n, USD)), [1n, 3n, 2n]));
  assert.deepEqual(parts2.map((p) => p.amount), [2n, 5n, 3n]);
});

test("allocate handles negative amounts symmetrically and preserves exact sum", () => {
  const parts = must(allocate(must(createMoney(-100n, USD)), [1n, 1n, 1n]));
  assert.deepEqual(parts.map((p) => p.amount), [-34n, -33n, -33n]);
  assert.equal(parts.reduce((acc, p) => acc + p.amount, 0n), -100n);
});

test("allocate handles zero ratios alongside positive ratios and rejects invalid ratios", () => {
  const parts = must(allocate(must(createMoney(5n, USD)), [0n, 1n, 1n]));
  assert.deepEqual(parts.map((p) => p.amount), [0n, 3n, 2n]);
  assert.deepEqual(allocate(must(createMoney(100n, USD)), []), { ok: false, error: "EmptyRatios" });
  assert.deepEqual(allocate(must(createMoney(100n, USD)), [1n, -1n]), { ok: false, error: "NegativeRatio" });
  assert.deepEqual(allocate(must(createMoney(100n, USD)), [0n, 0n]), { ok: false, error: "ZeroRatioSum" });
});

test("formats positive, negative, zero, zero-scale, and micro-scale amounts", () => {
  assert.equal(formatMoney(must(createMoney(1234n, USD))), "USD 12.34");
  assert.equal(formatMoney(must(createMoney(-5n, USD))), "-USD 0.05");
  assert.equal(formatMoney(must(createMoney(0n, USD))), "USD 0.00");
  assert.equal(formatMoney(must(createMoney(-1000n, JPY))), "-JPY 1000");
  assert.equal(formatMoney(must(createMoney(42n, MICROS))), "USD 0.000042");
});

test("formats and parses i64::MIN and i64::MAX without negation overflow", () => {
  const min = must(createMoney(-9223372036854775808n, USD));
  const max = must(createMoney(9223372036854775807n, USD));
  assert.equal(formatMoney(min), "-USD 92233720368547758.08");
  assert.equal(formatMoney(max), "USD 92233720368547758.07");
  assert.deepEqual(must(parseMoney("-USD 92233720368547758.08", 2)), min);
  assert.deepEqual(must(parseMoney("USD 92233720368547758.07", 2)), max);
  assert.deepEqual(parseMoney("USD 92233720368547758.08", 2), { ok: false, error: "Overflow" });
  assert.deepEqual(parseMoney("-USD 92233720368547758.09", 2), { ok: false, error: "Overflow" });
});

test("parseMoney rejects malformed strings and mismatched decimal precision", () => {
  assert.deepEqual(parseMoney("USD 12.3", 2), { ok: false, error: "InvalidFormat" });
  assert.deepEqual(parseMoney("USD 12.345", 2), { ok: false, error: "InvalidFormat" });
  assert.deepEqual(parseMoney("USD 12", 2), { ok: false, error: "InvalidFormat" });
  assert.deepEqual(parseMoney("JPY 12.0", 0), { ok: false, error: "InvalidFormat" });
  assert.deepEqual(parseMoney("USD12.34", 2), { ok: false, error: "InvalidFormat" });
  assert.deepEqual(parseMoney("USD .34", 2), { ok: false, error: "InvalidFormat" });
  assert.deepEqual(parseMoney("usd 1.00", 2), { ok: false, error: "InvalidCurrency" });
});

test("parseMoney round-trips negative zero and zero-scale JPY", () => {
  assert.equal(must(parseMoney("-USD 0.00", 2)).amount, 0n);
  assert.equal(must(parseMoney("-JPY 500", 0)).amount, -500n);
});

test("allocate handles i64::MIN without overflow", () => {
  const min = must(createMoney(-9223372036854775808n, USD));
  const parts = must(allocate(min, [1n, 1n]));
  assert.deepEqual(parts.map((p) => p.amount), [-4611686018427387904n, -4611686018427387904n]);
});
