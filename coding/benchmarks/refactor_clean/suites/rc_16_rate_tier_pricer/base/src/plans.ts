export type TierModel = "graduated" | "volume" | "package" | "flat";
export interface PriceTier { readonly upTo: number | null; readonly unitAmountCents: number; readonly flatFeeCents?: number; readonly packageSize?: number }
export interface PlanDefinition {
  readonly code: string; readonly baseFeeCents: number; readonly includedUnits: number;
  readonly minimumSpendCents?: number; readonly tierModel: TierModel; readonly tiers: readonly PriceTier[];
}
export interface TierLineItem { readonly tierIndex: number; readonly units: number; readonly amountCents: number }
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

class StarterPlanConfig {
  public build(): PlanDefinition {
    return { code: "starter", baseFeeCents: 2900, includedUnits: 1000, tierModel: "graduated", tiers: [{ upTo: 5000, unitAmountCents: 2 }, { upTo: null, unitAmountCents: 1 }] };
  }
}
class GrowthPlanConfig {
  public build(): PlanDefinition {
    return { code: "growth", baseFeeCents: 14900, includedUnits: 10000, minimumSpendCents: 19900, tierModel: "volume", tiers: [{ upTo: 25000, unitAmountCents: 2, flatFeeCents: 500 }, { upTo: null, unitAmountCents: 1, flatFeeCents: 0 }] };
  }
}
class EnterprisePlanConfig {
  public build(): PlanDefinition {
    return { code: "enterprise", baseFeeCents: 99900, includedUnits: 100000, minimumSpendCents: 120000, tierModel: "package", tiers: [{ upTo: 500000, unitAmountCents: 800, packageSize: 1000 }, { upTo: null, unitAmountCents: 500, packageSize: 1000 }] };
  }
}

export const BUILT_IN_PLANS: Readonly<Record<string, PlanDefinition>> = {
  starter: new StarterPlanConfig().build(),
  growth: new GrowthPlanConfig().build(),
  enterprise: new EnterprisePlanConfig().build(),
};
