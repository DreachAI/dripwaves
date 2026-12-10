import type { DomainEvent } from "./ingestion.ts";

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (v !== undefined) out[k] = canonicalize(v);
  }
  return out;
}

export function fingerprintEvent(event: DomainEvent): string {
  return JSON.stringify({
    entityId: event.entityId,
    seq: event.seq,
    kind: event.kind,
    payload: event.payload === undefined ? null : canonicalize(event.payload),
  });
}

export class DeduplicationWindowBuffer {
  private readonly retentionMs: number | undefined;
  private readonly watermarks = new Map<string, number>();
  private readonly seenByWorkspace = new Map<string, Map<string, string>>();
  private readonly acceptedByEntity = new Map<string, DomainEvent[]>();
  public ingested = 0;
  public accepted = 0;
  public duplicatesDropped = 0;
  public conflictsRejected = 0;
  public expiredDropped = 0;

  public constructor(retentionMs?: number) {
    if (retentionMs !== undefined && (!Number.isSafeInteger(retentionMs) || retentionMs < 0)) {
      throw new RangeError("retentionMs must be a non-negative integer");
    }
    this.retentionMs = retentionMs;
  }

  public add(event: DomainEvent): "accepted" | "duplicate" | "conflict" | "expired" {
    this.ingested += 1;
    let seen = this.seenByWorkspace.get(event.workspaceId);
    if (seen === undefined) {
      seen = new Map<string, string>();
      this.seenByWorkspace.set(event.workspaceId, seen);
    }
    const fp = fingerprintEvent(event);
    const existing = seen.get(event.eventId);
    if (existing !== undefined) {
      if (existing === fp) {
        this.duplicatesDropped += 1;
        return "duplicate";
      }
      this.conflictsRejected += 1;
      return "conflict";
    }
    const watermark = this.watermarks.get(event.workspaceId);
    if (this.retentionMs !== undefined && watermark !== undefined && watermark - event.timestampMs > this.retentionMs) {
      this.expiredDropped += 1;
      return "expired";
    }
    if (watermark === undefined || event.timestampMs > watermark) {
      this.watermarks.set(event.workspaceId, event.timestampMs);
    }
    seen.set(event.eventId, fp);
    const entityKey = `${event.workspaceId}\0${event.entityId}`;
    const list = this.acceptedByEntity.get(entityKey) ?? [];
    list.push({
      ...event,
      ...(event.payload !== undefined ? { payload: structuredClone(event.payload) } : {}),
    });
    this.acceptedByEntity.set(entityKey, list);
    this.accepted += 1;
    return "accepted";
  }

  public entries(): IterableIterator<[string, readonly DomainEvent[]]> {
    return this.acceptedByEntity.entries();
  }
}
