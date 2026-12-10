import type { ClaimOptions, ClaimedLease } from "./backoff.ts";
import type { DeadLetterHandler } from "./deadLetter.ts";
import type { OutboxStateStore } from "./store.ts";

export class OutboxLeaseClaimer {
  private readonly store: OutboxStateStore;
  private readonly deadLetter: DeadLetterHandler;

  public constructor(store: OutboxStateStore, deadLetter: DeadLetterHandler) {
    this.store = store;
    this.deadLetter = deadLetter;
  }

  public claimBatch(options: ClaimOptions, nowMs: number): readonly ClaimedLease[] {
    if (options.workerId.trim().length === 0) throw new RangeError("workerId must be non-empty");
    if (!Number.isSafeInteger(options.limit) || options.limit < 1) throw new RangeError("limit must be a positive integer");
    if (!Number.isSafeInteger(options.leaseDurationMs) || options.leaseDurationMs < 1) {
      throw new RangeError("leaseDurationMs must be a positive integer");
    }
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new RangeError("nowMs must be a non-negative integer");

    const candidates = this.store
      .allRecords()
      .filter((rec) => {
        if (options.workspaceId !== undefined && rec.workspaceId !== options.workspaceId) return false;
        if (options.topic !== undefined && rec.topic !== options.topic) return false;
        if (rec.status === "pending") return rec.availableAtMs <= nowMs;
        if (rec.status === "claimed") return rec.leaseExpiresAtMs !== null && rec.leaseExpiresAtMs <= nowMs;
        return false;
      })
      .sort((a, b) => (a.availableAtMs - b.availableAtMs) || (a.createdAtMs - b.createdAtMs) || (a.sequence - b.sequence));

    const claimed: ClaimedLease[] = [];
    for (const rec of candidates) {
      if (claimed.length >= options.limit) break;
      if (rec.status === "claimed" && rec.attempts >= rec.maxAttempts) {
        this.deadLetter.moveToDeadLetter(rec, "LEASE_EXPIRED_MAX_ATTEMPTS", nowMs);
        continue;
      }
      const token = this.store.allocateFencingToken();
      rec.status = "claimed";
      rec.attempts += 1;
      rec.fencingToken = token;
      rec.workerId = options.workerId;
      rec.leaseExpiresAtMs = nowMs + options.leaseDurationMs;
      claimed.push({
        message: this.store.toPublic(rec),
        fencingToken: token,
        workerId: options.workerId,
        leaseExpiresAtMs: rec.leaseExpiresAtMs,
      });
    }
    return claimed;
  }
}
