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

const U64_MAX = 18446744073709551615n;
const U32_MAX = 4294967295;

function isU64(v: bigint): boolean {
  return v >= 0n && v <= U64_MAX;
}

function clampU64(v: bigint): bigint {
  if (v < 0n) return 0n;
  return v > U64_MAX ? U64_MAX : v;
}

function splitmix64Next(state: bigint): readonly [bigint, bigint] {
  const nextState = BigInt.asUintN(64, state + 0x9e3779b97f4a7c15n);
  let z = nextState;
  z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
  z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
  z = BigInt.asUintN(64, z ^ (z >> 31n));
  return [nextState, z];
}

export function createCircuitBreaker(
  config: BreakerConfig,
): Result<CircuitBreaker, BreakerError> {
  if (
    !isU64(config.windowMs) ||
    !isU64(config.baseOpenMs) ||
    !isU64(config.maxOpenMs) ||
    !isU64(config.jitterSeed) ||
    !isU64(config.startMs)
  ) {
    return { ok: false, error: "OutOfRange" };
  }
  if (
    config.windowMs === 0n ||
    !Number.isInteger(config.minCalls) ||
    config.minCalls <= 0 ||
    !Number.isInteger(config.failureRateBps) ||
    config.failureRateBps <= 0 ||
    config.failureRateBps > 10000 ||
    config.baseOpenMs === 0n ||
    config.maxOpenMs < config.baseOpenMs ||
    !Number.isInteger(config.halfOpenMaxCalls) ||
    config.halfOpenMaxCalls <= 0
  ) {
    return { ok: false, error: "InvalidConfig" };
  }

  let state: BreakerState = { kind: "Closed" };
  const windowEntries: Array<{ readonly ts: bigint; readonly isFail: boolean }> = [];
  let windowHead = 0;
  let windowFailures = 0;
  let rngState = config.jitterSeed;
  let lastMs = config.startMs;

  function windowLen(): number {
    return windowEntries.length - windowHead;
  }

  function clearWindow(): void {
    windowEntries.length = 0;
    windowHead = 0;
    windowFailures = 0;
  }

  function pruneWindow(nowMs: bigint): void {
    const cutoff = nowMs > config.windowMs ? nowMs - config.windowMs : 0n;
    while (windowHead < windowEntries.length) {
      const front = windowEntries[windowHead];
      if (front !== undefined && front.ts <= cutoff) {
        windowHead += 1;
        if (front.isFail) {
          windowFailures -= 1;
        }
      } else {
        break;
      }
    }
    if (windowHead > 64 && windowHead * 2 >= windowEntries.length) {
      windowEntries.splice(0, windowHead);
      windowHead = 0;
    }
  }

  function advanceClock(nowMs: bigint): Result<null, BreakerError> {
    if (!isU64(nowMs)) {
      return { ok: false, error: "OutOfRange" };
    }
    if (nowMs < lastMs) {
      return { ok: false, error: "ClockWentBackwards" };
    }
    lastMs = nowMs;
    pruneWindow(nowMs);
    if (state.kind === "Open" && nowMs >= state.nextAttemptAtMs) {
      state = {
        kind: "HalfOpen",
        inFlight: 0,
        successes: 0,
        consecutiveOpens: state.consecutiveOpens,
      };
    }
    return { ok: true, value: null };
  }

  function computeBackoffMs(consecutiveOpens: number): bigint {
    const shift = Math.min(Math.max(consecutiveOpens - 1, 0), 30);
    const mult = 1n << BigInt(shift);
    const prod = config.baseOpenMs * mult;
    const raw = prod > config.maxOpenMs ? config.maxOpenMs : prod;
    const half = raw / 2n;
    const [nextRng, rand] = splitmix64Next(rngState);
    rngState = nextRng;
    const jitter = half === 0n ? 0n : rand % (half + 1n);
    const sum = half + jitter;
    return sum > raw ? raw : sum;
  }

  function tripOpen(nowMs: bigint, consecutiveOpens: number): void {
    const delay = computeBackoffMs(consecutiveOpens);
    const nextAttemptAtMs = clampU64(nowMs + delay);
    clearWindow();
    state = {
      kind: "Open",
      openedAtMs: nowMs,
      nextAttemptAtMs,
      consecutiveOpens,
    };
  }

  function currentSnapshot(): BreakerSnapshot {
    return {
      state,
      windowTotal: windowLen(),
      windowFailures,
    };
  }

  return {
    ok: true,
    value: {
      allowRequest(nowMs: bigint): Result<AllowDecision, BreakerError> {
        const adv = advanceClock(nowMs);
        if (!adv.ok) return adv;
        if (state.kind === "Closed") {
          return { ok: true, value: { kind: "Allowed", state } };
        }
        if (state.kind === "Open") {
          const retryAfterMs =
            state.nextAttemptAtMs > nowMs ? state.nextAttemptAtMs - nowMs : 0n;
          return {
            ok: true,
            value: { kind: "Rejected", retryAfterMs, state },
          };
        }
        if (state.inFlight + state.successes < config.halfOpenMaxCalls) {
          state = {
            kind: "HalfOpen",
            inFlight: state.inFlight + 1,
            successes: state.successes,
            consecutiveOpens: state.consecutiveOpens,
          };
          return { ok: true, value: { kind: "Allowed", state } };
        }
        return {
          ok: true,
          value: { kind: "Rejected", retryAfterMs: 0n, state },
        };
      },

      recordSuccess(nowMs: bigint): Result<BreakerSnapshot, BreakerError> {
        const adv = advanceClock(nowMs);
        if (!adv.ok) return adv;
        if (state.kind === "Closed") {
          windowEntries.push({ ts: nowMs, isFail: false });
        } else if (state.kind === "HalfOpen") {
          const nextInFlight = Math.max(state.inFlight - 1, 0);
          const nextSuccesses = state.successes + 1;
          if (nextSuccesses >= config.halfOpenMaxCalls) {
            state = { kind: "Closed" };
            clearWindow();
          } else {
            state = {
              kind: "HalfOpen",
              inFlight: nextInFlight,
              successes: nextSuccesses,
              consecutiveOpens: state.consecutiveOpens,
            };
          }
        }
        return { ok: true, value: currentSnapshot() };
      },

      recordFailure(nowMs: bigint): Result<BreakerSnapshot, BreakerError> {
        const adv = advanceClock(nowMs);
        if (!adv.ok) return adv;
        if (state.kind === "Closed") {
          windowEntries.push({ ts: nowMs, isFail: true });
          windowFailures += 1;
          const total = windowLen();
          if (
            total >= config.minCalls &&
            BigInt(windowFailures) * 10000n >=
              BigInt(total) * BigInt(config.failureRateBps)
          ) {
            tripOpen(nowMs, 1);
          }
        } else if (state.kind === "HalfOpen") {
          const nextConsec = Math.min(state.consecutiveOpens + 1, U32_MAX);
          tripOpen(nowMs, nextConsec);
        }
        return { ok: true, value: currentSnapshot() };
      },

      snapshot(nowMs: bigint): Result<BreakerSnapshot, BreakerError> {
        const adv = advanceClock(nowMs);
        if (!adv.ok) return adv;
        return { ok: true, value: currentSnapshot() };
      },
    },
  };
}
