export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export interface BucketConfig {
  readonly capacity: bigint;
  readonly refillPerSec: bigint;
  readonly initialTokens?: bigint;
  readonly startMs: bigint;
}

export type BucketError =
  | "InvalidCapacity"
  | "InvalidRefillRate"
  | "InitialExceedsCapacity"
  | "ZeroCost"
  | "ExceedsCapacity"
  | "ClockWentBackwards"
  | "OutOfRange";

export type AcquireOutcome =
  | { readonly kind: "Allowed"; readonly remainingTokens: bigint }
  | {
      readonly kind: "Limited";
      readonly retryAfterMs: bigint;
      readonly availableTokens: bigint;
    };

export interface TokenBucket {
  available(nowMs: bigint): Result<bigint, BucketError>;
  tryAcquire(cost: bigint, nowMs: bigint): Result<AcquireOutcome, BucketError>;
  timeUntilFullMs(nowMs: bigint): Result<bigint, BucketError>;
}

const U64_MAX = 18446744073709551615n;

function isU64(v: bigint): boolean {
  return v >= 0n && v <= U64_MAX;
}

function clampU64(v: bigint): bigint {
  return v > U64_MAX ? U64_MAX : v;
}

export function createTokenBucket(config: BucketConfig): Result<TokenBucket, BucketError> {
  if (!isU64(config.capacity) || !isU64(config.refillPerSec) || !isU64(config.startMs)) {
    return { ok: false, error: "OutOfRange" };
  }
  if (config.initialTokens !== undefined && !isU64(config.initialTokens)) {
    return { ok: false, error: "OutOfRange" };
  }
  if (config.capacity === 0n) {
    return { ok: false, error: "InvalidCapacity" };
  }
  if (config.refillPerSec === 0n) {
    return { ok: false, error: "InvalidRefillRate" };
  }
  const initial = config.initialTokens ?? config.capacity;
  if (initial > config.capacity) {
    return { ok: false, error: "InitialExceedsCapacity" };
  }

  const capacity = config.capacity;
  const capacityMilli = capacity * 1000n;
  const refillPerSec = config.refillPerSec;
  let tokensMilli = initial * 1000n;
  let lastRefillMs = config.startMs;

  function refill(nowMs: bigint): Result<null, BucketError> {
    if (!isU64(nowMs)) {
      return { ok: false, error: "OutOfRange" };
    }
    if (nowMs < lastRefillMs) {
      return { ok: false, error: "ClockWentBackwards" };
    }
    const elapsedMs = nowMs - lastRefillMs;
    if (elapsedMs > 0n) {
      const added = elapsedMs * refillPerSec;
      const next = tokensMilli + added;
      tokensMilli = next > capacityMilli ? capacityMilli : next;
      lastRefillMs = nowMs;
    }
    return { ok: true, value: null };
  }

  return {
    ok: true,
    value: {
      available(nowMs: bigint): Result<bigint, BucketError> {
        const r = refill(nowMs);
        if (!r.ok) return r;
        return { ok: true, value: tokensMilli / 1000n };
      },
      tryAcquire(cost: bigint, nowMs: bigint): Result<AcquireOutcome, BucketError> {
        if (!isU64(cost)) {
          return { ok: false, error: "OutOfRange" };
        }
        if (cost === 0n) {
          return { ok: false, error: "ZeroCost" };
        }
        if (cost > capacity) {
          return { ok: false, error: "ExceedsCapacity" };
        }
        const r = refill(nowMs);
        if (!r.ok) return r;
        const costMilli = cost * 1000n;
        if (tokensMilli >= costMilli) {
          tokensMilli -= costMilli;
          return {
            ok: true,
            value: { kind: "Allowed", remainingTokens: tokensMilli / 1000n },
          };
        }
        const deficitMilli = costMilli - tokensMilli;
        const wait = (deficitMilli + refillPerSec - 1n) / refillPerSec;
        return {
          ok: true,
          value: {
            kind: "Limited",
            retryAfterMs: clampU64(wait),
            availableTokens: tokensMilli / 1000n,
          },
        };
      },
      timeUntilFullMs(nowMs: bigint): Result<bigint, BucketError> {
        const r = refill(nowMs);
        if (!r.ok) return r;
        const deficit = capacityMilli - tokensMilli;
        if (deficit === 0n) {
          return { ok: true, value: 0n };
        }
        const wait = (deficit + refillPerSec - 1n) / refillPerSec;
        return { ok: true, value: clampU64(wait) };
      },
    },
  };
}
