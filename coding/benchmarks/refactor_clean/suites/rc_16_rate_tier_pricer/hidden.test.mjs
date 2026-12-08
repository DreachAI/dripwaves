import test from "node:test";
import assert from "node:assert/strict";
import { calculateTieredUsage, priceSubscription, prorateCents } from "./src/index.ts";

test("applies prorated minimum commitment, percentage discount before coupon, and clamps discount", () => {
  const res = priceSubscription({
    plan: "growth",
    quantity: 5000, // <= 10000 included -> 0 billable
    activeSeconds: 15,
    periodSeconds: 30,
    discountBps: 1000, // 10%
    couponCents: 999999,
    taxRateBps: 1000,
  });
  assert.equal(res.proratedBaseCents, 7450); // 14900 / 2
  assert.equal(res.commitmentTopUpCents, 2500); // min 19900/2 = 9950 -> topup 2500
  assert.equal(res.grossSubtotalCents, 9950);
  assert.equal(res.discountCents, 9950);
  assert.equal(res.netSubtotalCents, 0);
  assert.equal(res.taxCents, 0);
  assert.equal(res.totalCents, 0);
});

test("exact BigInt proration avoids floating-point drift on large integer cents and half-to-even ties", () => {
  // 100000001 * 1 / 2 = 50000000.5 -> even is 50000000
  assert.equal(prorateCents(100000001, 1, 2), 50000000);
  // 100000003 * 1 / 2 = 50000001.5 -> even is 50000002
  assert.equal(prorateCents(100000003, 1, 2), 50000002);
  assert.equal(prorateCents(999999999, 0, 1000), 0);
  assert.equal(prorateCents(999999999, 1000, 1000), 999999999);
});

test("handles flat model, zero quantity, and graduated package spanning multiple tiers", () => {
  assert.deepEqual(calculateTieredUsage(0, "flat", [{ upTo: null, unitAmountCents: 500 }]), {
    totalCents: 0,
    lines: [],
  });
  assert.deepEqual(calculateTieredUsage(42, "flat", [{ upTo: null, unitAmountCents: 500, flatFeeCents: 50 }]), {
    totalCents: 550,
    lines: [{ tierIndex: 0, units: 42, amountCents: 550 }],
  });
  const multiPkg = calculateTieredUsage(500001, "package", [
    { upTo: 500000, unitAmountCents: 800, packageSize: 1000, flatFeeCents: 100 },
    { upTo: null, unitAmountCents: 500, packageSize: 1000, flatFeeCents: 50 },
  ]);
  assert.equal(multiPkg.totalCents, 500 * 800 + 100 + 1 * 500 + 50);
  assert.equal(multiPkg.lines.length, 2);
});

test("rejects invalid tier definitions, unknown plan, prototype keys, and out-of-range inputs", () => {
  assert.throws(() => priceSubscription({ plan: "toString", quantity: 1, activeSeconds: 1, periodSeconds: 1 }), RangeError);
  assert.throws(() => calculateTieredUsage(10, "graduated", []), RangeError);
  assert.throws(
    () => calculateTieredUsage(10, "graduated", [{ upTo: null, unitAmountCents: 1 }, { upTo: 20, unitAmountCents: 2 }]),
    RangeError,
  );
  assert.throws(
    () => calculateTieredUsage(10, "graduated", [{ upTo: 10, unitAmountCents: 1 }, { upTo: 10, unitAmountCents: 2 }]),
    RangeError,
  );
  assert.throws(
    () => calculateTieredUsage(15, "graduated", [{ upTo: 10, unitAmountCents: 1 }]),
    RangeError,
  );
  assert.throws(
    () => calculateTieredUsage(15, "volume", [{ upTo: 10, unitAmountCents: 1 }]),
    RangeError,
  );
  assert.throws(() => calculateTieredUsage(1, "package", [{ upTo: null, unitAmountCents: 10 }]), RangeError);
  assert.throws(() => prorateCents(100, 11, 10), RangeError);
  assert.throws(() => prorateCents(100, -1, 10), RangeError);
  assert.throws(() => prorateCents(100, 5, 0), RangeError);
  assert.throws(() => priceSubscription({ plan: "starter", quantity: -1, activeSeconds: 1, periodSeconds: 1 }), RangeError);
  assert.throws(() => priceSubscription({ plan: "starter", quantity: 1, activeSeconds: 1, periodSeconds: 1, discountBps: 10001 }), RangeError);
});
