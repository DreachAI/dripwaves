import { DiscountAndTaxPipeline } from "./discounts.ts";
import { BUILT_IN_PLANS, type InvoiceBreakdown, type PlanDefinition, type PriceTier, type SubscriptionUsageInput, type TierLineItem, type TierModel } from "./plans.ts";
import { ProrationCalculator } from "./proration.ts";
import { TierCalculatorFactory, type TierUsageResult } from "./tiers.ts";

export { BUILT_IN_PLANS };
export type { InvoiceBreakdown, PlanDefinition, PriceTier, SubscriptionUsageInput, TierLineItem, TierModel, TierUsageResult };

class RateTierPricerService {
  private readonly tierFactory = new TierCalculatorFactory();
  private readonly proration = new ProrationCalculator();
  private readonly discountPipeline = new DiscountAndTaxPipeline();

  public resolvePlan(plan: string | PlanDefinition): PlanDefinition {
    if (typeof plan !== "string") return plan;
    const found = Object.hasOwn(BUILT_IN_PLANS, plan) ? BUILT_IN_PLANS[plan] : undefined;
    if (found === undefined) throw new RangeError(`Unknown built-in plan: ${plan}`);
    return found;
  }

  public price(input: SubscriptionUsageInput): InvoiceBreakdown {
    if (!Number.isSafeInteger(input.quantity) || input.quantity < 0) throw new RangeError("quantity must be a non-negative integer");
    const plan = this.resolvePlan(input.plan);
    if (!Number.isSafeInteger(plan.baseFeeCents) || plan.baseFeeCents < 0) throw new RangeError("baseFeeCents must be a non-negative integer");
    if (!Number.isSafeInteger(plan.includedUnits) || plan.includedUnits < 0) throw new RangeError("includedUnits must be a non-negative integer");
    const proratedBaseCents = this.proration.prorate(plan.baseFeeCents, input.activeSeconds, input.periodSeconds);
    const billableUnits = Math.max(0, input.quantity - plan.includedUnits);
    const usage = this.tierFactory.create(plan.tierModel).calculate(billableUnits, plan.tiers);
    const rawGross = proratedBaseCents + usage.totalCents;
    let commitmentTopUpCents = 0;
    if (plan.minimumSpendCents !== undefined) {
      if (!Number.isSafeInteger(plan.minimumSpendCents) || plan.minimumSpendCents < 0) throw new RangeError("minimumSpendCents must be a non-negative integer");
      const proratedMin = this.proration.prorate(plan.minimumSpendCents, input.activeSeconds, input.periodSeconds);
      if (proratedMin > rawGross) commitmentTopUpCents = proratedMin - rawGross;
    }
    const grossSubtotalCents = rawGross + commitmentTopUpCents;
    const finalized = this.discountPipeline.apply(grossSubtotalCents, input.discountBps ?? 0, input.couponCents ?? 0, input.taxRateBps ?? 0);
    return {
      planCode: plan.code, billableUnits, proratedBaseCents, usageCents: usage.totalCents,
      commitmentTopUpCents, grossSubtotalCents, discountCents: finalized.discountCents,
      netSubtotalCents: finalized.netSubtotalCents, taxCents: finalized.taxCents,
      totalCents: finalized.totalCents, tierLines: usage.lines,
    };
  }
}

const DEFAULT_PRICER = new RateTierPricerService();
const DEFAULT_PRORATION = new ProrationCalculator();
const DEFAULT_FACTORY = new TierCalculatorFactory();

export function prorateCents(amountCents: number, usedSeconds: number, totalSeconds: number): number {
  return DEFAULT_PRORATION.prorate(amountCents, usedSeconds, totalSeconds);
}
export function calculateTieredUsage(quantity: number, model: TierModel, tiers: readonly PriceTier[]): TierUsageResult {
  if (!Number.isSafeInteger(quantity) || quantity < 0) throw new RangeError("quantity must be a non-negative integer");
  return DEFAULT_FACTORY.create(model).calculate(quantity, tiers);
}
export function priceSubscription(input: SubscriptionUsageInput): InvoiceBreakdown {
  return DEFAULT_PRICER.price(input);
}
