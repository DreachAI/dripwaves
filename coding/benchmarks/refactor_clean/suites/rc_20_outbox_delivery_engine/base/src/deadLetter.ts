import type { RedriveResult } from "./backoff.ts";
import type { MutableRecord, OutboxStateStore } from "./store.ts";

export class DeadLetterHandler {
  private readonly store: OutboxStateStore;

  public constructor(store: OutboxStateStore) {
    this.store = store;
  }

  public moveToDeadLetter(rec: MutableRecord, reason: string, nowMs: number): void {
    rec.status = "dead_letter";
    rec.deadLetteredAtMs = nowMs;
    rec.workerId = null;
    rec.leaseExpiresAtMs = null;
    rec.lastError = reason;
  }

  public redrive(messageId: string, workspaceId: string, nowMs: number): RedriveResult {
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new RangeError("nowMs must be a non-negative integer");
    const rec = this.store.findById(messageId);
    if (rec === undefined || rec.workspaceId !== workspaceId) {
      return { ok: false, reason: "NOT_FOUND" };
    }
    if (rec.status !== "dead_letter") {
      return { ok: false, reason: "INVALID_STATE" };
    }
    rec.status = "pending";
    rec.attempts = 0;
    rec.availableAtMs = nowMs;
    rec.deadLetteredAtMs = null;
    rec.lastError = null;
    return { ok: true, message: this.store.toPublic(rec) };
  }
}
