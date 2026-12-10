import type { PriceTier, TierLineItem, TierModel, TierUsageResult } from "./index.ts";

export function mulRatioBankers(amount: number, num: number, den: number): number {
  if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(num) || !Number.isSafeInteger(den) || den <= 0) {
    throw new RangeError("Invalid integer ratio inputs");
  }
  const prod = BigInt(amount) * BigInt(num);
  const d = BigInt(den);
  const neg = prod < 0n;
  const abs = neg ? -prod : prod;
  const q = abs / d;
  const twice = (abs % d) * 2n;
  const rounded = twice > d || (twice === d && (q & 1n) === 1n) ? q + 1n : q;
  const out = Number(neg ? -rounded : rounded);
  if (!Number.isSafeInteger(out)) throw new RangeError("Result overflows safe integer");
  return out;
}

export function prorateCents(amountCents: number, usedSeconds: number, totalSeconds: number): number {
  if (!Number.isSafeInteger(totalSeconds) || totalSeconds <= 0) throw new RangeError("totalSeconds must be a positive integer");
  if (!Number.isSafeInteger(usedSeconds) || usedSeconds < 0 || usedSeconds > totalSeconds) {
    throw new RangeError("usedSeconds must be an integer between 0 and totalSeconds");
  }
  return mulRatioBankers(amountCents, usedSeconds, totalSeconds);
}

export function calculateTieredUsage(quantity: number, model: TierModel, tiers: readonly PriceTier[]): TierUsageResult {
  if (!Number.isSafeInteger(quantity) || quantity < 0) throw new RangeError("quantity must be a non-negative integer");
  if (tiers.length === 0) throw new RangeError("At least one price tier is required");

  let prevBound = 0;
  for (const [i, t] of tiers.entries()) {
    if (!Number.isSafeInteger(t.unitAmountCents) || t.unitAmountCents < 0) throw new RangeError("unitAmountCents must be a non-negative integer");
    if (t.flatFeeCents !== undefined && (!Number.isSafeInteger(t.flatFeeCents) || t.flatFeeCents < 0)) throw new RangeError("flatFeeCents must be a non-negative integer");
    if (model === "package" && (!Number.isSafeInteger(t.packageSize ?? 0) || (t.packageSize ?? 0) < 1)) throw new RangeError("package tier requires positive integer packageSize");
    if (t.upTo === null) {
      if (i !== tiers.length - 1) throw new RangeError("Unbounded tier must be the final tier");
    } else {
      if (!Number.isSafeInteger(t.upTo) || t.upTo <= prevBound) throw new RangeError("Tier upTo bounds must be strictly increasing positive integers");
      prevBound = t.upTo;
    }
  }
  if (quantity === 0) return { totalCents: 0, lines: [] };

  if (model === "flat") {
    const first = tiers[0];
    if (!first) return { totalCents: 0, lines: [] };
    const amountCents = first.unitAmountCents + (first.flatFeeCents ?? 0);
    return { totalCents: amountCents, lines: [{ tierIndex: 0, units: quantity, amountCents }] };
  }
  if (model === "volume") {
    for (const [i, t] of tiers.entries()) {
      if (t.upTo === null || quantity <= t.upTo) {
        const amountCents = quantity * t.unitAmountCents + (t.flatFeeCents ?? 0);
        return { totalCents: amountCents, lines: [{ tierIndex: i, units: quantity, amountCents }] };
      }
    }
    throw new RangeError("Quantity exceeds maximum configured tier bound");
  }

  const lines: TierLineItem[] = [];
  let prev = 0;
  let totalCents = 0;
  for (const [i, t] of tiers.entries()) {
    if (prev >= quantity) break;
    const upper = t.upTo === null ? quantity : Math.min(quantity, t.upTo);
    const units = upper - prev;
    if (units > 0) {
      const pack = t.packageSize ?? 1;
      const billed = model === "package" ? Math.floor((units + pack - 1) / pack) : units;
      const amountCents = billed * t.unitAmountCents + (t.flatFeeCents ?? 0);
      lines.push({ tierIndex: i, units, amountCents });
      totalCents += amountCents;
    }
    prev = upper;
  }
  if (prev < quantity) throw new RangeError("Quantity exceeds maximum configured tier bound");
  return { totalCents, lines };
}
