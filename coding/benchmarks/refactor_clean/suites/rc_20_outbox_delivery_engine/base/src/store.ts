import type { OutboxMessage, OutboxStats, OutboxStatus } from "./backoff.ts";

export interface MutableRecord {
  readonly id: string; readonly sequence: number; readonly workspaceId: string; readonly topic: string;
  readonly idempotencyKey: string; readonly fingerprint: string; readonly payload: Readonly<Record<string, unknown>>;
  status: OutboxStatus; attempts: number; readonly maxAttempts: number; fencingToken: number;
  deliveredFencingToken: number | null; workerId: string | null; leaseExpiresAtMs: number | null;
  readonly createdAtMs: number; availableAtMs: number; deliveredAtMs: number | null; deadLetteredAtMs: number | null; lastError: string | null;
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (v !== undefined) out[k] = canonicalize(v);
  }
  return out;
}

export function payloadFingerprint(topic: string, payload: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ topic, payload: canonicalize(payload) });
}

export class OutboxStateStore {
  private readonly records = new Map<string, MutableRecord>();
  private readonly idempotencyIndex = new Map<string, string>();
  private nextSequence = 0;
  private nextFencingToken = 0;

  public allocateSequence(): number { this.nextSequence += 1; return this.nextSequence; }
  public allocateFencingToken(): number { this.nextFencingToken += 1; return this.nextFencingToken; }
  public findById(id: string): MutableRecord | undefined { return this.records.get(id); }
  public findByIdempotency(workspaceId: string, idempotencyKey: string): MutableRecord | undefined {
    const id = this.idempotencyIndex.get(`${workspaceId}\0${idempotencyKey}`);
    return id !== undefined ? this.records.get(id) : undefined;
  }
  public insert(rec: MutableRecord): void {
    this.records.set(rec.id, rec);
    this.idempotencyIndex.set(`${rec.workspaceId}\0${rec.idempotencyKey}`, rec.id);
  }
  public allRecords(): MutableRecord[] { return [...this.records.values()]; }

  public toPublic(rec: MutableRecord): OutboxMessage {
    return {
      id: rec.id, workspaceId: rec.workspaceId, topic: rec.topic, idempotencyKey: rec.idempotencyKey,
      payload: structuredClone(rec.payload), status: rec.status, attempts: rec.attempts, maxAttempts: rec.maxAttempts,
      fencingToken: rec.fencingToken, deliveredFencingToken: rec.deliveredFencingToken, workerId: rec.workerId,
      leaseExpiresAtMs: rec.leaseExpiresAtMs, createdAtMs: rec.createdAtMs, availableAtMs: rec.availableAtMs,
      deliveredAtMs: rec.deliveredAtMs, deadLetteredAtMs: rec.deadLetteredAtMs, lastError: rec.lastError,
    };
  }

  public computeStats(workspaceId?: string): OutboxStats {
    let pending = 0; let claimed = 0; let delivered = 0; let deadLetter = 0;
    for (const rec of this.records.values()) {
      if (workspaceId !== undefined && rec.workspaceId !== workspaceId) continue;
      if (rec.status === "pending") pending += 1;
      else if (rec.status === "claimed") claimed += 1;
      else if (rec.status === "delivered") delivered += 1;
      else deadLetter += 1;
    }
    return { pending, claimed, delivered, deadLetter };
  }
}
