import test from "node:test";
import assert from "node:assert/strict";
import { BUILT_IN_PLANS, calculateTieredUsage, priceSubscription, prorateCents } from "./src/index.ts";

test("prices built-in starter graduated plan with included units and tax", () => {
  const res = priceSubscription({
    plan: "starter",
    quantity: 7000, // 6000 billable: 5000*2 + 1000*1 = 11000
    activeSeconds: 86400,
    periodSeconds: 86400,
    taxRateBps: 825,
  });
  assert.equal(res.billableUnits, 6000);
  assert.equal(res.proratedBaseCents, 2900);
  assert.equal(res.usageCents, 11000);
  assert.equal(res.grossSubtotalCents, 13900);
  assert.equal(res.taxCents, 1147); // 13900 * 825 / 10000 = 1146.75 -> 1147
  assert.equal(res.totalCents, 15047);
  assert.deepEqual(res.tierLines, [
    { tierIndex: 0, units: 5000, amountCents: 10000 },
    { tierIndex: 1, units: 1000, amountCents: 1000 },
  ]);
});

test("prices volume and package tier models", () => {
  const vol = calculateTieredUsage(30000, "volume", BUILT_IN_PLANS.growth.tiers);
  assert.equal(vol.totalCents, 30000);
  assert.deepEqual(vol.lines, [{ tierIndex: 1, units: 30000, amountCents: 30000 }]);

  const pkg = calculateTieredUsage(1001, "package", BUILT_IN_PLANS.enterprise.tiers);
  assert.equal(pkg.totalCents, 1600); // ceil(1001/1000)=2 packs * 800
});

test("prorateCents uses exact banker's half-to-even rounding", () => {
  assert.equal(prorateCents(5, 1, 2), 2);
  assert.equal(prorateCents(7, 1, 2), 4);
  assert.equal(prorateCents(-5, 1, 2), -2);
  assert.equal(prorateCents(-7, 1, 2), -4);
});
