import { calculateTieredUsage, mulRatioBankers, prorateCents } from "./math.ts";

export { calculateTieredUsage, prorateCents };
export type TierModel = "graduated" | "volume" | "package" | "flat";
export interface PriceTier { readonly upTo: number | null; readonly unitAmountCents: number; readonly flatFeeCents?: number; readonly packageSize?: number }
export interface PlanDefinition {
  readonly code: string; readonly baseFeeCents: number; readonly includedUnits: number;
  readonly minimumSpendCents?: number; readonly tierModel: TierModel; readonly tiers: readonly PriceTier[];
}
export interface TierLineItem { readonly tierIndex: number; readonly units: number; readonly amountCents: number }
export interface TierUsageResult { readonly totalCents: number; readonly lines: readonly TierLineItem[] }
export interface SubscriptionUsageInput {
  readonly plan: string | PlanDefinition; readonly quantity: number; readonly activeSeconds: number;
  readonly periodSeconds: number; readonly discountBps?: number; readonly couponCents?: number; readonly taxRateBps?: number;
}
export interface InvoiceBreakdown {
  readonly planCode: string; readonly billableUnits: number; readonly proratedBaseCents: number;
  readonly usageCents: number; readonly commitmentTopUpCents: number; readonly grossSubtotalCents: number;
  readonly discountCents: number; readonly netSubtotalCents: number; readonly taxCents: number;
  readonly totalCents: number; readonly tierLines: readonly TierLineItem[];
}

export const BUILT_IN_PLANS: Readonly<Record<string, PlanDefinition>> = {
  starter: { code: "starter", baseFeeCents: 2900, includedUnits: 1000, tierModel: "graduated", tiers: [{ upTo: 5000, unitAmountCents: 2 }, { upTo: null, unitAmountCents: 1 }] },
  growth: { code: "growth", baseFeeCents: 14900, includedUnits: 10000, minimumSpendCents: 19900, tierModel: "volume", tiers: [{ upTo: 25000, unitAmountCents: 2, flatFeeCents: 500 }, { upTo: null, unitAmountCents: 1, flatFeeCents: 0 }] },
  enterprise: { code: "enterprise", baseFeeCents: 99900, includedUnits: 100000, minimumSpendCents: 120000, tierModel: "package", tiers: [{ upTo: 500000, unitAmountCents: 800, packageSize: 1000 }, { upTo: null, unitAmountCents: 500, packageSize: 1000 }] },
};

const checkInt = (val: number, min: number, max: number, name: string): void => {
  if (!Number.isSafeInteger(val) || val < min || val > max) throw new RangeError(`${name} out of range`);
};

export function priceSubscription(input: SubscriptionUsageInput): InvoiceBreakdown {
  checkInt(input.quantity, 0, Number.MAX_SAFE_INTEGER, "quantity");
  const plan = typeof input.plan === "string" ? (Object.hasOwn(BUILT_IN_PLANS, input.plan) ? BUILT_IN_PLANS[input.plan] : undefined) : input.plan;
  if (!plan) throw new RangeError(`Unknown built-in plan: ${String(input.plan)}`);
  checkInt(plan.baseFeeCents, 0, Number.MAX_SAFE_INTEGER, "baseFeeCents");
  checkInt(plan.includedUnits, 0, Number.MAX_SAFE_INTEGER, "includedUnits");
  const discountBps = input.discountBps ?? 0;
  const couponCents = input.couponCents ?? 0;
  const taxRateBps = input.taxRateBps ?? 0;
  checkInt(discountBps, 0, 10000, "discountBps");
  checkInt(couponCents, 0, Number.MAX_SAFE_INTEGER, "couponCents");
  checkInt(taxRateBps, 0, 10000, "taxRateBps");

  const proratedBaseCents = prorateCents(plan.baseFeeCents, input.activeSeconds, input.periodSeconds);
  const billableUnits = Math.max(0, input.quantity - plan.includedUnits);
  const usage = calculateTieredUsage(billableUnits, plan.tierModel, plan.tiers);
  const rawGross = proratedBaseCents + usage.totalCents;
  let commitmentTopUpCents = 0;
  if (plan.minimumSpendCents !== undefined) {
    checkInt(plan.minimumSpendCents, 0, Number.MAX_SAFE_INTEGER, "minimumSpendCents");
    const minCents = prorateCents(plan.minimumSpendCents, input.activeSeconds, input.periodSeconds);
    if (minCents > rawGross) commitmentTopUpCents = minCents - rawGross;
  }
  const grossSubtotalCents = rawGross + commitmentTopUpCents;
  const pctDiscount = mulRatioBankers(grossSubtotalCents, discountBps, 10000);
  const discountCents = pctDiscount + Math.min(grossSubtotalCents - pctDiscount, couponCents);
  const netSubtotalCents = grossSubtotalCents - discountCents;
  const taxCents = mulRatioBankers(netSubtotalCents, taxRateBps, 10000);
  return {
    planCode: plan.code, billableUnits, proratedBaseCents, usageCents: usage.totalCents, commitmentTopUpCents,
    grossSubtotalCents, discountCents, netSubtotalCents, taxCents, totalCents: netSubtotalCents + taxCents, tierLines: usage.lines,
  };
}
