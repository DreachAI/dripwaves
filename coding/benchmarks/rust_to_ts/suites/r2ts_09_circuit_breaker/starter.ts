export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export interface BreakerConfig {
  readonly windowMs: bigint;
  readonly minCalls: number;
  readonly failureRateBps: number;
  readonly baseOpenMs: bigint;
  readonly maxOpenMs: bigint;
  readonly halfOpenMaxCalls: number;
  readonly jitterSeed: bigint;
  readonly startMs: bigint;
}

export type BreakerError = "InvalidConfig" | "ClockWentBackwards" | "OutOfRange";

export type BreakerState =
  | { readonly kind: "Closed" }
  | {
      readonly kind: "Open";
      readonly openedAtMs: bigint;
      readonly nextAttemptAtMs: bigint;
      readonly consecutiveOpens: number;
    }
  | {
      readonly kind: "HalfOpen";
      readonly inFlight: number;
      readonly successes: number;
      readonly consecutiveOpens: number;
    };

export interface BreakerSnapshot {
  readonly state: BreakerState;
  readonly windowTotal: number;
  readonly windowFailures: number;
}

export type AllowDecision =
  | { readonly kind: "Allowed"; readonly state: BreakerState }
  | {
      readonly kind: "Rejected";
      readonly retryAfterMs: bigint;
      readonly state: BreakerState;
    };

export interface CircuitBreaker {
  allowRequest(nowMs: bigint): Result<AllowDecision, BreakerError>;
  recordSuccess(nowMs: bigint): Result<BreakerSnapshot, BreakerError>;
  recordFailure(nowMs: bigint): Result<BreakerSnapshot, BreakerError>;
  snapshot(nowMs: bigint): Result<BreakerSnapshot, BreakerError>;
}

export function createCircuitBreaker(
  config: BreakerConfig,
): Result<CircuitBreaker, BreakerError> {
  void config;
  throw new Error("not implemented");
}
