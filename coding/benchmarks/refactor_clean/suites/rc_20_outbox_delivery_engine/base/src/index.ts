import {
  CappedExponentialBackoffStrategy,
  type AckResult, type ClaimOptions, type ClaimedLease, type EnqueueInput, type HeartbeatResult,
  type NackResult, type OutboxEngine, type OutboxMessage, type OutboxPolicy, type OutboxStats,
  type OutboxStatus, type RedriveResult, type TransitionFailureReason,
} from "./backoff.ts";
import { OutboxLeaseClaimer } from "./claimer.ts";
import { DeadLetterHandler } from "./deadLetter.ts";
import { OutboxStateStore, payloadFingerprint } from "./store.ts";

export type {
  AckResult, ClaimOptions, ClaimedLease, EnqueueInput, HeartbeatResult, NackResult,
  OutboxEngine, OutboxMessage, OutboxPolicy, OutboxStats, OutboxStatus, RedriveResult, TransitionFailureReason,
};

class OutboxDeliveryManager implements OutboxEngine {
  private readonly store = new OutboxStateStore();
  private readonly backoff: CappedExponentialBackoffStrategy;
  private readonly deadLetter: DeadLetterHandler;
  private readonly claimer: OutboxLeaseClaimer;
  private readonly defaultMaxAttempts: number;

  public constructor(policy?: OutboxPolicy) {
    this.backoff = new CappedExponentialBackoffStrategy(policy);
    this.deadLetter = new DeadLetterHandler(this.store);
    this.claimer = new OutboxLeaseClaimer(this.store, this.deadLetter);
    const maxAttempts = policy?.defaultMaxAttempts ?? 5;
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new RangeError("defaultMaxAttempts must be a positive integer");
    this.defaultMaxAttempts = maxAttempts;
  }

  public enqueue(input: EnqueueInput, nowMs: number): { readonly created: boolean; readonly message: OutboxMessage } {
    if (!input.workspaceId.trim() || !input.topic.trim() || !input.idempotencyKey.trim()) {
      throw new RangeError("workspaceId, topic, and idempotencyKey must be non-empty");
    }
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new RangeError("nowMs must be a non-negative integer");
    const availableAtMs = input.availableAtMs ?? nowMs;
    if (!Number.isSafeInteger(availableAtMs) || availableAtMs < 0) throw new RangeError("availableAtMs must be a non-negative integer");
    const maxAttempts = input.maxAttempts ?? this.defaultMaxAttempts;
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new RangeError("maxAttempts must be a positive integer");

    const fp = payloadFingerprint(input.topic, input.payload);
    const existing = this.store.findByIdempotency(input.workspaceId, input.idempotencyKey);
    if (existing !== undefined) {
      if (existing.fingerprint !== fp) throw new Error("IDEMPOTENCY_CONFLICT");
      return { created: false, message: this.store.toPublic(existing) };
    }
    const seq = this.store.allocateSequence();
    const rec = {
      id: `msg_${seq}`, sequence: seq, workspaceId: input.workspaceId, topic: input.topic,
      idempotencyKey: input.idempotencyKey, fingerprint: fp, payload: structuredClone(input.payload),
      status: "pending" as const, attempts: 0, maxAttempts, fencingToken: 0, deliveredFencingToken: null,
      workerId: null, leaseExpiresAtMs: null, createdAtMs: nowMs, availableAtMs, deliveredAtMs: null,
      deadLetteredAtMs: null, lastError: null,
    };
    this.store.insert(rec);
    return { created: true, message: this.store.toPublic(rec) };
  }

  public claim(options: ClaimOptions, nowMs: number): readonly ClaimedLease[] {
    return this.claimer.claimBatch(options, nowMs);
  }

  public heartbeat(messageId: string, fencingToken: number, extendMs: number, nowMs: number): HeartbeatResult {
    if (!Number.isSafeInteger(extendMs) || extendMs < 1 || !Number.isSafeInteger(nowMs) || nowMs < 0) {
      throw new RangeError("extendMs must be >= 1 and nowMs >= 0");
    }
    const rec = this.store.findById(messageId);
    if (rec === undefined) return { ok: false, reason: "NOT_FOUND" };
    if (rec.status !== "claimed") return { ok: false, reason: "INVALID_STATE" };
    if (rec.fencingToken !== fencingToken) return { ok: false, reason: "STALE_FENCING_TOKEN" };
    if (rec.leaseExpiresAtMs === null || nowMs >= rec.leaseExpiresAtMs) return { ok: false, reason: "LEASE_EXPIRED" };
    rec.leaseExpiresAtMs = nowMs + extendMs;
    return { ok: true, leaseExpiresAtMs: rec.leaseExpiresAtMs, message: this.store.toPublic(rec) };
  }

  public ack(messageId: string, fencingToken: number, nowMs: number): AckResult {
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new RangeError("nowMs must be a non-negative integer");
    const rec = this.store.findById(messageId);
    if (rec === undefined) return { ok: false, reason: "NOT_FOUND" };
    if (rec.status === "delivered") {
      return rec.deliveredFencingToken === fencingToken
        ? { ok: true, idempotent: true, message: this.store.toPublic(rec) }
        : { ok: false, reason: "STALE_FENCING_TOKEN" };
    }
    if (rec.status !== "claimed") return { ok: false, reason: "INVALID_STATE" };
    if (rec.fencingToken !== fencingToken) return { ok: false, reason: "STALE_FENCING_TOKEN" };
    if (rec.leaseExpiresAtMs === null || nowMs >= rec.leaseExpiresAtMs) return { ok: false, reason: "LEASE_EXPIRED" };
    rec.status = "delivered";
    rec.deliveredAtMs = nowMs;
    rec.deliveredFencingToken = fencingToken;
    rec.workerId = null;
    rec.leaseExpiresAtMs = null;
    return { ok: true, idempotent: false, message: this.store.toPublic(rec) };
  }

  public nack(messageId: string, fencingToken: number, errorReason: string, nowMs: number, options?: { readonly permanent?: boolean }): NackResult {
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new RangeError("nowMs must be a non-negative integer");
    const rec = this.store.findById(messageId);
    if (rec === undefined) return { ok: false, reason: "NOT_FOUND" };
    if (rec.status !== "claimed") return { ok: false, reason: "INVALID_STATE" };
    if (rec.fencingToken !== fencingToken) return { ok: false, reason: "STALE_FENCING_TOKEN" };
    if (rec.leaseExpiresAtMs === null || nowMs >= rec.leaseExpiresAtMs) return { ok: false, reason: "LEASE_EXPIRED" };
    if (options?.permanent === true || rec.attempts >= rec.maxAttempts) {
      this.deadLetter.moveToDeadLetter(rec, errorReason, nowMs);
      return { ok: true, status: "dead_letter", nextAttemptAtMs: null, message: this.store.toPublic(rec) };
    }
    const delay = this.backoff.compute(rec.attempts);
    rec.status = "pending";
    rec.availableAtMs = nowMs + delay;
    rec.workerId = null;
    rec.leaseExpiresAtMs = null;
    rec.lastError = errorReason;
    return { ok: true, status: "pending", nextAttemptAtMs: rec.availableAtMs, message: this.store.toPublic(rec) };
  }

  public redriveDeadLetter(messageId: string, workspaceId: string, nowMs: number): RedriveResult {
    return this.deadLetter.redrive(messageId, workspaceId, nowMs);
  }

  public getMessage(messageId: string, workspaceId: string): OutboxMessage | null {
    const rec = this.store.findById(messageId);
    return rec !== undefined && rec.workspaceId === workspaceId ? this.store.toPublic(rec) : null;
  }

  public stats(workspaceId?: string): OutboxStats { return this.store.computeStats(workspaceId); }
}

export function computeBackoffMs(attempt: number, policy?: OutboxPolicy): number {
  return new CappedExponentialBackoffStrategy(policy).compute(attempt);
}

export function createOutboxEngine(policy?: OutboxPolicy): OutboxEngine {
  return new OutboxDeliveryManager(policy);
}
