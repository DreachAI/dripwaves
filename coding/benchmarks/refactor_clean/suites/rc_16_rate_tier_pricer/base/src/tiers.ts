import type { PriceTier, TierLineItem, TierModel } from "./plans.ts";

export interface TierUsageResult {
  readonly totalCents: number;
  readonly lines: readonly TierLineItem[];
}

function validateTiers(tiers: readonly PriceTier[], model: TierModel): void {
  if (tiers.length === 0) throw new RangeError("At least one price tier is required");
  let prevUpTo = 0;
  for (let i = 0; i < tiers.length; i += 1) {
    const t = tiers[i];
    if (t === undefined) continue;
    if (!Number.isSafeInteger(t.unitAmountCents) || t.unitAmountCents < 0) {
      throw new RangeError("unitAmountCents must be a non-negative integer");
    }
    if (t.flatFeeCents !== undefined && (!Number.isSafeInteger(t.flatFeeCents) || t.flatFeeCents < 0)) {
      throw new RangeError("flatFeeCents must be a non-negative integer");
    }
    if (model === "package" && (!Number.isSafeInteger(t.packageSize ?? 0) || (t.packageSize ?? 0) < 1)) {
      throw new RangeError("package tier requires positive integer packageSize");
    }
    if (t.upTo === null) {
      if (i !== tiers.length - 1) throw new RangeError("Unbounded tier must be the final tier");
    } else {
      if (!Number.isSafeInteger(t.upTo) || t.upTo <= prevUpTo) {
        throw new RangeError("Tier upTo bounds must be strictly increasing positive integers");
      }
      prevUpTo = t.upTo;
    }
  }
}

abstract class BaseTierCalculator {
  public abstract calculate(quantity: number, tiers: readonly PriceTier[]): TierUsageResult;
}

class FlatTierCalculator extends BaseTierCalculator {
  public calculate(quantity: number, tiers: readonly PriceTier[]): TierUsageResult {
    validateTiers(tiers, "flat");
    if (quantity === 0) return { totalCents: 0, lines: [] };
    const tier = tiers[0];
    if (tier === undefined) return { totalCents: 0, lines: [] };
    const amount = tier.unitAmountCents + (tier.flatFeeCents ?? 0);
    return { totalCents: amount, lines: [{ tierIndex: 0, units: quantity, amountCents: amount }] };
  }
}

class GraduatedTierCalculator extends BaseTierCalculator {
  public calculate(quantity: number, tiers: readonly PriceTier[]): TierUsageResult {
    validateTiers(tiers, "graduated");
    if (quantity === 0) return { totalCents: 0, lines: [] };
    const lines: TierLineItem[] = [];
    let prev = 0;
    let total = 0;
    for (let i = 0; i < tiers.length; i += 1) {
      const tier = tiers[i];
      if (tier === undefined) continue;
      if (quantity <= prev) break;
      const upper = tier.upTo === null ? quantity : Math.min(quantity, tier.upTo);
      const units = upper - prev;
      if (units > 0) {
        const amount = units * tier.unitAmountCents + (tier.flatFeeCents ?? 0);
        lines.push({ tierIndex: i, units, amountCents: amount });
        total += amount;
      }
      prev = upper;
    }
    if (prev < quantity) throw new RangeError("Quantity exceeds maximum configured tier bound");
    return { totalCents: total, lines };
  }
}

class VolumeTierCalculator extends BaseTierCalculator {
  public calculate(quantity: number, tiers: readonly PriceTier[]): TierUsageResult {
    validateTiers(tiers, "volume");
    if (quantity === 0) return { totalCents: 0, lines: [] };
    for (let i = 0; i < tiers.length; i += 1) {
      const tier = tiers[i];
      if (tier === undefined) continue;
      if (tier.upTo === null || quantity <= tier.upTo) {
        const amount = quantity * tier.unitAmountCents + (tier.flatFeeCents ?? 0);
        return { totalCents: amount, lines: [{ tierIndex: i, units: quantity, amountCents: amount }] };
      }
    }
    throw new RangeError("Quantity exceeds maximum configured tier bound");
  }
}

class PackageTierCalculator extends BaseTierCalculator {
  public calculate(quantity: number, tiers: readonly PriceTier[]): TierUsageResult {
    validateTiers(tiers, "package");
    if (quantity === 0) return { totalCents: 0, lines: [] };
    const lines: TierLineItem[] = [];
    let prev = 0;
    let total = 0;
    for (let i = 0; i < tiers.length; i += 1) {
      const tier = tiers[i];
      if (tier === undefined) continue;
      if (quantity <= prev) break;
      const upper = tier.upTo === null ? quantity : Math.min(quantity, tier.upTo);
      const units = upper - prev;
      if (units > 0) {
        const packSize = tier.packageSize ?? 1;
        const packs = Math.floor((units + packSize - 1) / packSize);
        const amount = packs * tier.unitAmountCents + (tier.flatFeeCents ?? 0);
        lines.push({ tierIndex: i, units, amountCents: amount });
        total += amount;
      }
      prev = upper;
    }
    if (prev < quantity) throw new RangeError("Quantity exceeds maximum configured tier bound");
    return { totalCents: total, lines };
  }
}

export class TierCalculatorFactory {
  public create(model: TierModel): BaseTierCalculator {
    if (model === "flat") return new FlatTierCalculator();
    if (model === "graduated") return new GraduatedTierCalculator();
    if (model === "volume") return new VolumeTierCalculator();
    return new PackageTierCalculator();
  }
}
