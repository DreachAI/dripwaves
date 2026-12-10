export interface Rate {
  readonly capacity: bigint;
  readonly tokensPerSecond: bigint;
}

export interface Balance {
  readonly tokens: bigint;
  /** Fractional tokens retained to the nearest thousandth. */
  readonly fractionalMillis: bigint;
}

export interface Withdrawal extends Balance {
  readonly accepted: boolean;
}

export function clockMillis(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("clock must return nonnegative integer milliseconds");
  }
  return BigInt(value);
}

const SCALE = 1000n;

export class TokenBucket {
  private credit: bigint;
  private anchor: bigint;
  private readonly ceiling: bigint;
  private readonly refillPerMillis: bigint;

  constructor(rate: Rate, nowMs: number) {
    if (rate.capacity < 1n || rate.tokensPerSecond < 0n) {
      throw new RangeError("invalid capacity or refill rate");
    }
    this.anchor = clockMillis(nowMs);
    this.ceiling = rate.capacity * SCALE;
    this.refillPerMillis = rate.tokensPerSecond;
    this.credit = this.ceiling;
  }

  balance(nowMs: number): Balance {
    this.update(nowMs);
    return this.snapshot();
  }

  take(tokens: bigint, nowMs: number): Withdrawal {
    if (tokens < 0n) {
      throw new RangeError("work cost must be nonnegative");
    }
    this.update(nowMs);
    const cost = tokens * SCALE;
    if (this.credit < cost) {
      return { accepted: false, ...this.snapshot() };
    }
    this.credit -= cost;
    return { accepted: true, ...this.snapshot() };
  }

  private update(nowMs: number): void {
    const now = clockMillis(nowMs);
    const elapsed = now - this.anchor;
    this.anchor = now; // A clock reset rebases the next interval without awarding elapsed credit.
    if (elapsed <= 0n) {
      return;
    }
    const balance = this.credit + elapsed * this.refillPerMillis;
    this.credit = balance < this.ceiling ? balance : this.ceiling;
  }

  private snapshot(): Balance {
    return { tokens: this.credit / SCALE, fractionalMillis: this.credit % SCALE };
  }
}
