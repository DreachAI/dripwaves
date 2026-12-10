import { computeBackoffMs, fingerprint } from "./backoff.ts";

export { computeBackoffMs };
export type OutboxStatus = "pending" | "claimed" | "delivered" | "dead_letter";
export interface OutboxPolicy { readonly baseDelayMs?: number; readonly maxDelayMs?: number; readonly defaultMaxAttempts?: number }
export interface OutboxMessage {
  readonly id: string; readonly workspaceId: string; readonly topic: string; readonly idempotencyKey: string;
  readonly payload: Readonly<Record<string, unknown>>; readonly status: OutboxStatus; readonly attempts: number;
  readonly maxAttempts: number; readonly fencingToken: number; readonly deliveredFencingToken: number | null;
  readonly workerId: string | null; readonly leaseExpiresAtMs: number | null; readonly createdAtMs: number;
  readonly availableAtMs: number; readonly deliveredAtMs: number | null; readonly deadLetteredAtMs: number | null; readonly lastError: string | null;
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
type Entry = { -readonly [K in keyof OutboxMessage]: OutboxMessage[K] } & { readonly seq: number; readonly fp: string };

const checkInt = (v: number, min: number, name: string): void => {
  if (!Number.isSafeInteger(v) || v < min) throw new RangeError(`${name} must be an integer >= ${min}`);
};
const toPublic = ({ seq: _s, fp: _f, ...rest }: Entry): OutboxMessage => ({ ...rest, payload: structuredClone(rest.payload) });

export function createOutboxEngine(policy?: OutboxPolicy): OutboxEngine {
  computeBackoffMs(1, policy);
  const defaultMaxAttempts = policy?.defaultMaxAttempts ?? 5;
  checkInt(defaultMaxAttempts, 1, "defaultMaxAttempts");
  const byId = new Map<string, Entry>();
  const byKey = new Map<string, Entry>();
  let seq = 0;
  let token = 0;

  const checkClaim = (id: string, fencingToken: number, nowMs: number) => {
    const rec = byId.get(id);
    if (!rec) return { ok: false as const, reason: "NOT_FOUND" as const };
    if (rec.status !== "claimed") return { ok: false as const, reason: "INVALID_STATE" as const };
    if (rec.fencingToken !== fencingToken) return { ok: false as const, reason: "STALE_FENCING_TOKEN" as const };
    if (rec.leaseExpiresAtMs === null || nowMs >= rec.leaseExpiresAtMs) return { ok: false as const, reason: "LEASE_EXPIRED" as const };
    return { ok: true as const, rec };
  };

  return {
    enqueue(input, nowMs) {
      if (!input.workspaceId.trim() || !input.topic.trim() || !input.idempotencyKey.trim()) throw new RangeError("workspaceId, topic, and idempotencyKey must be non-empty");
      checkInt(nowMs, 0, "nowMs");
      const availableAtMs = input.availableAtMs ?? nowMs;
      const maxAttempts = input.maxAttempts ?? defaultMaxAttempts;
      checkInt(availableAtMs, 0, "availableAtMs");
      checkInt(maxAttempts, 1, "maxAttempts");
      const fp = fingerprint(input.topic, input.payload);
      const key = `${input.workspaceId}\0${input.idempotencyKey}`;
      const existing = byKey.get(key);
      if (existing) {
        if (existing.fp !== fp) throw new Error("IDEMPOTENCY_CONFLICT");
        return { created: false, message: toPublic(existing) };
      }
      seq += 1;
      const rec: Entry = {
        id: `msg_${seq}`, seq, workspaceId: input.workspaceId, topic: input.topic, idempotencyKey: input.idempotencyKey,
        fp, payload: structuredClone(input.payload), status: "pending", attempts: 0, maxAttempts, fencingToken: 0,
        deliveredFencingToken: null, workerId: null, leaseExpiresAtMs: null, createdAtMs: nowMs, availableAtMs,
        deliveredAtMs: null, deadLetteredAtMs: null, lastError: null,
      };
      byId.set(rec.id, rec);
      byKey.set(key, rec);
      return { created: true, message: toPublic(rec) };
    },
    claim(options, nowMs) {
      if (!options.workerId.trim()) throw new RangeError("workerId must be non-empty");
      checkInt(options.limit, 1, "limit");
      checkInt(options.leaseDurationMs, 1, "leaseDurationMs");
      checkInt(nowMs, 0, "nowMs");
      const due = [...byId.values()]
        .filter((r) => (options.workspaceId === undefined || r.workspaceId === options.workspaceId)
          && (options.topic === undefined || r.topic === options.topic)
          && ((r.status === "pending" && r.availableAtMs <= nowMs) || (r.status === "claimed" && r.leaseExpiresAtMs !== null && r.leaseExpiresAtMs <= nowMs)))
        .sort((a, b) => (a.availableAtMs - b.availableAtMs) || (a.createdAtMs - b.createdAtMs) || (a.seq - b.seq));
      const leases: ClaimedLease[] = [];
      for (const rec of due) {
        if (leases.length >= options.limit) break;
        if (rec.status === "claimed" && rec.attempts >= rec.maxAttempts) {
          rec.status = "dead_letter"; rec.deadLetteredAtMs = nowMs; rec.workerId = null; rec.leaseExpiresAtMs = null; rec.lastError = "LEASE_EXPIRED_MAX_ATTEMPTS";
          continue;
        }
        token += 1;
        rec.status = "claimed"; rec.attempts += 1; rec.fencingToken = token; rec.workerId = options.workerId; rec.leaseExpiresAtMs = nowMs + options.leaseDurationMs;
        leases.push({ message: toPublic(rec), fencingToken: token, workerId: options.workerId, leaseExpiresAtMs: rec.leaseExpiresAtMs });
      }
      return leases;
    },
    heartbeat(messageId, fencingToken, extendMs, nowMs) {
      checkInt(extendMs, 1, "extendMs"); checkInt(nowMs, 0, "nowMs");
      const res = checkClaim(messageId, fencingToken, nowMs);
      if (!res.ok) return res;
      res.rec.leaseExpiresAtMs = nowMs + extendMs;
      return { ok: true, leaseExpiresAtMs: res.rec.leaseExpiresAtMs, message: toPublic(res.rec) };
    },
    ack(messageId, fencingToken, nowMs) {
      checkInt(nowMs, 0, "nowMs");
      const rec = byId.get(messageId);
      if (rec?.status === "delivered") {
        return rec.deliveredFencingToken === fencingToken ? { ok: true, idempotent: true, message: toPublic(rec) } : { ok: false, reason: "STALE_FENCING_TOKEN" };
      }
      const res = checkClaim(messageId, fencingToken, nowMs);
      if (!res.ok) return res;
      res.rec.status = "delivered"; res.rec.deliveredAtMs = nowMs; res.rec.deliveredFencingToken = fencingToken; res.rec.workerId = null; res.rec.leaseExpiresAtMs = null;
      return { ok: true, idempotent: false, message: toPublic(res.rec) };
    },
    nack(messageId, fencingToken, errorReason, nowMs, options) {
      checkInt(nowMs, 0, "nowMs");
      const res = checkClaim(messageId, fencingToken, nowMs);
      if (!res.ok) return res;
      const rec = res.rec;
      rec.workerId = null; rec.leaseExpiresAtMs = null; rec.lastError = errorReason;
      if (options?.permanent || rec.attempts >= rec.maxAttempts) {
        rec.status = "dead_letter"; rec.deadLetteredAtMs = nowMs;
        return { ok: true, status: "dead_letter", nextAttemptAtMs: null, message: toPublic(rec) };
      }
      rec.status = "pending"; rec.availableAtMs = nowMs + computeBackoffMs(rec.attempts, policy);
      return { ok: true, status: "pending", nextAttemptAtMs: rec.availableAtMs, message: toPublic(rec) };
    },
    redriveDeadLetter(messageId, workspaceId, nowMs) {
      checkInt(nowMs, 0, "nowMs");
      const rec = byId.get(messageId);
      if (!rec || rec.workspaceId !== workspaceId) return { ok: false, reason: "NOT_FOUND" };
      if (rec.status !== "dead_letter") return { ok: false, reason: "INVALID_STATE" };
      rec.status = "pending"; rec.attempts = 0; rec.availableAtMs = nowMs; rec.deadLetteredAtMs = null; rec.lastError = null;
      return { ok: true, message: toPublic(rec) };
    },
    getMessage: (messageId, workspaceId) => { const r = byId.get(messageId); return r && r.workspaceId === workspaceId ? toPublic(r) : null; },
    stats(workspaceId) {
      let pending = 0; let claimed = 0; let delivered = 0; let deadLetter = 0;
      for (const r of byId.values()) {
        if (workspaceId !== undefined && r.workspaceId !== workspaceId) continue;
        if (r.status === "pending") pending += 1; else if (r.status === "claimed") claimed += 1; else if (r.status === "delivered") delivered += 1; else deadLetter += 1;
      }
      return { pending, claimed, delivered, deadLetter };
    },
  };
}
