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

export function createTokenBucket(config: BucketConfig): Result<TokenBucket, BucketError> {
  void config;
  throw new Error("not implemented");
}
