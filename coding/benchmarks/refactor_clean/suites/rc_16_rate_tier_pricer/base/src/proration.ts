export class ProrationCalculator {
  public roundHalfToEvenRatio(amount: number, numerator: number, denominator: number): number {
    if (!Number.isSafeInteger(amount)) throw new RangeError("amount must be a safe integer");
    if (!Number.isSafeInteger(numerator)) throw new RangeError("numerator must be a safe integer");
    if (!Number.isSafeInteger(denominator) || denominator <= 0) {
      throw new RangeError("denominator must be a positive safe integer");
    }
    const product = BigInt(amount) * BigInt(numerator);
    const den = BigInt(denominator);
    const neg = product < 0n;
    const abs = neg ? -product : product;
    const q = abs / den;
    const r = abs % den;
    const twice = r * 2n;
    const rounded = twice > den || (twice === den && (q & 1n) === 1n) ? q + 1n : q;
    const signed = neg ? -rounded : rounded;
    const out = Number(signed);
    if (!Number.isSafeInteger(out)) throw new RangeError("Prorated result overflows safe integer");
    return out;
  }

  public prorate(amountCents: number, usedSeconds: number, totalSeconds: number): number {
    if (!Number.isSafeInteger(totalSeconds) || totalSeconds <= 0) {
      throw new RangeError("totalSeconds must be a positive integer");
    }
    if (!Number.isSafeInteger(usedSeconds) || usedSeconds < 0 || usedSeconds > totalSeconds) {
      throw new RangeError("usedSeconds must be an integer between 0 and totalSeconds");
    }
    return this.roundHalfToEvenRatio(amountCents, usedSeconds, totalSeconds);
  }
}
