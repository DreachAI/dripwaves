export type OutboxStatus = "pending" | "claimed" | "delivered" | "dead_letter";
export interface OutboxPolicy { readonly baseDelayMs?: number; readonly maxDelayMs?: number; readonly defaultMaxAttempts?: number }
export interface OutboxMessage {
  readonly id: string; readonly workspaceId: string; readonly topic: string; readonly idempotencyKey: string;
  readonly payload: Readonly<Record<string, unknown>>; readonly status: OutboxStatus; readonly attempts: number;
  readonly maxAttempts: number; readonly fencingToken: number; readonly deliveredFencingToken: number | null;
  readonly workerId: string | null; readonly leaseExpiresAtMs: number | null; readonly createdAtMs: number;
  readonly availableAtMs: number; readonly deliveredAtMs: number | null; readonly deadLetteredAtMs: number | null;
  readonly lastError: string | null;
}
export interface EnqueueInput { readonly workspaceId: string; readonly topic: string; readonly idempotencyKey: string; readonly payload: Readonly<Record<string, unknown>>; readonly availableAtMs?: number; readonly maxAttempts?: number }
export interface ClaimOptions { readonly workerId: string; readonly limit: number; readonly leaseDurationMs: number; readonly workspaceId?: string; readonly topic?: string }
export interface ClaimedLease { readonly message: OutboxMessage; readonly fencingToken: number; readonly workerId: string; readonly leaseExpiresAtMs: number }
export type TransitionFailureReason = "NOT_FOUND" | "INVALID_STATE" | "STALE_FENCING_TOKEN" | "LEASE_EXPIRED";
export type HeartbeatResult = { readonly ok: true; readonly leaseExpiresAtMs: number; readonly message: OutboxMessage } | { readonly ok: false; readonly reason: TransitionFailureReason };
export type AckResult = { readonly ok: true; readonly idempotent: boolean; readonly message: OutboxMessage } | { readonly ok: false; readonly reason: TransitionFailureReason };
export type NackResult = { readonly ok: true; readonly status: "pending" | "dead_letter"; readonly nextAttemptAtMs: number | null; readonly message: OutboxMessage } | { readonly ok: false; readonly reason: TransitionFailureReason };
export type RedriveResult = { readonly ok: true; readonly message: OutboxMessage } | { readonly ok: false; readonly reason: "NOT_FOUND" | "INVALID_STATE" };
export interface OutboxStats { readonly pending: number; readonly claimed: number; readonly delivered: number; readonly deadLetter: number }
export interface OutboxEngine {
  enqueue(input: EnqueueInput, nowMs: number): { readonly created: boolean; readonly message: OutboxMessage };
  claim(options: ClaimOptions, nowMs: number): readonly ClaimedLease[];
  heartbeat(messageId: string, fencingToken: number, extendMs: number, nowMs: number): HeartbeatResult;
  ack(messageId: string, fencingToken: number, nowMs: number): AckResult;
  nack(messageId: string, fencingToken: number, errorReason: string, nowMs: number, options?: { readonly permanent?: boolean }): NackResult;
  redriveDeadLetter(messageId: string, workspaceId: string, nowMs: number): RedriveResult;
  getMessage(messageId: string, workspaceId: string): OutboxMessage | null;
  stats(workspaceId?: string): OutboxStats;
}

export class CappedExponentialBackoffStrategy {
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  public constructor(policy?: OutboxPolicy) {
    const base = policy?.baseDelayMs ?? 1000;
    const max = policy?.maxDelayMs ?? 60000;
    if (!Number.isSafeInteger(base) || base < 0) throw new RangeError("baseDelayMs must be a non-negative integer");
    if (!Number.isSafeInteger(max) || max < base) throw new RangeError("maxDelayMs must be an integer >= baseDelayMs");
    this.baseDelayMs = base;
    this.maxDelayMs = max;
  }
  public compute(attempt: number): number {
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw new RangeError("attempt must be a positive integer");
    if (this.baseDelayMs === 0) return 0;
    const scaled = BigInt(this.baseDelayMs) << BigInt(Math.min(attempt - 1, 60));
    const cap = BigInt(this.maxDelayMs);
    return Number(scaled > cap ? cap : scaled);
  }
}
