import { ProrationCalculator } from "./proration.ts";

export interface DiscountTaxResult {
  readonly discountCents: number;
  readonly netSubtotalCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
}

export class DiscountAndTaxPipeline {
  private readonly math = new ProrationCalculator();

  public apply(
    grossSubtotalCents: number,
    discountBps: number,
    couponCents: number,
    taxRateBps: number,
  ): DiscountTaxResult {
    if (!Number.isSafeInteger(discountBps) || discountBps < 0 || discountBps > 10000) {
      throw new RangeError("discountBps must be an integer between 0 and 10000");
    }
    if (!Number.isSafeInteger(couponCents) || couponCents < 0) {
      throw new RangeError("couponCents must be a non-negative integer");
    }
    if (!Number.isSafeInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000) {
      throw new RangeError("taxRateBps must be an integer between 0 and 10000");
    }
    const percentDiscount = this.math.roundHalfToEvenRatio(grossSubtotalCents, discountBps, 10000);
    const afterPercent = grossSubtotalCents - percentDiscount;
    const appliedCoupon = Math.min(afterPercent, couponCents);
    const discountCents = percentDiscount + appliedCoupon;
    const netSubtotalCents = grossSubtotalCents - discountCents;
    const taxCents = this.math.roundHalfToEvenRatio(netSubtotalCents, taxRateBps, 10000);
    return {
      discountCents,
      netSubtotalCents,
      taxCents,
      totalCents: netSubtotalCents + taxCents,
    };
  }
}
