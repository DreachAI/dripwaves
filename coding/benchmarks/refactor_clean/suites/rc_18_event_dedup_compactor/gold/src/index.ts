import { fingerprint, replayEntity } from "./state.ts";

export type EventKind = "upsert" | "patch" | "delete";
export interface DomainEvent {
  readonly eventId: string; readonly workspaceId: string; readonly entityId: string;
  readonly seq: number; readonly timestampMs: number; readonly kind: EventKind; readonly payload?: Readonly<Record<string, unknown>>;
}
export interface CompactedEntity {
  readonly workspaceId: string; readonly entityId: string; readonly deleted: boolean;
  readonly versionSeq: number; readonly updatedAtMs: number; readonly data: Readonly<Record<string, unknown>> | null;
}
export interface CompactionStats {
  readonly ingested: number; readonly accepted: number; readonly duplicatesDropped: number;
  readonly conflictsRejected: number; readonly expiredDropped: number; readonly staleDropped: number; readonly orphanPatchesDropped: number;
}
export interface CompactionReport { readonly entities: readonly CompactedEntity[]; readonly stats: CompactionStats }
export interface CompactorOptions { readonly retentionMs?: number; readonly allowResurrection?: boolean; readonly includeTombstones?: boolean }
export interface EventCompactor {
  ingest(event: DomainEvent): "accepted" | "duplicate" | "conflict" | "expired";
  ingestBatch(events: readonly DomainEvent[]): void;
  snapshot(workspaceId?: string): CompactionReport;
}

const cmpLex = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function createEventCompactor(options?: CompactorOptions): EventCompactor {
  const retentionMs = options?.retentionMs;
  if (retentionMs !== undefined && (!Number.isSafeInteger(retentionMs) || retentionMs < 0)) {
    throw new RangeError("retentionMs must be a non-negative integer");
  }
  const allowResurrection = options?.allowResurrection ?? true;
  const includeTombstones = options?.includeTombstones ?? false;
  const watermarks = new Map<string, number>();
  const seenByWs = new Map<string, Map<string, string>>();
  const byEntity = new Map<string, DomainEvent[]>();
  const counts = { ingested: 0, accepted: 0, duplicatesDropped: 0, conflictsRejected: 0, expiredDropped: 0 };

  const ingest = (event: DomainEvent): "accepted" | "duplicate" | "conflict" | "expired" => {
    if (!event.eventId.trim() || !event.workspaceId.trim() || !event.entityId.trim()) throw new RangeError("IDs must be non-empty");
    if (!Number.isSafeInteger(event.seq) || event.seq < 1) throw new RangeError("seq must be a positive integer");
    if (!Number.isSafeInteger(event.timestampMs) || event.timestampMs < 0) throw new RangeError("timestampMs must be a non-negative integer");

    counts.ingested += 1;
    let seen = seenByWs.get(event.workspaceId);
    if (!seen) { seen = new Map(); seenByWs.set(event.workspaceId, seen); }
    const fp = fingerprint(event);
    const prev = seen.get(event.eventId);
    if (prev !== undefined) {
      if (prev === fp) { counts.duplicatesDropped += 1; return "duplicate"; }
      counts.conflictsRejected += 1;
      return "conflict";
    }
    const wm = watermarks.get(event.workspaceId);
    if (retentionMs !== undefined && wm !== undefined && wm - event.timestampMs > retentionMs) {
      counts.expiredDropped += 1;
      return "expired";
    }
    if (wm === undefined || event.timestampMs > wm) watermarks.set(event.workspaceId, event.timestampMs);
    seen.set(event.eventId, fp);
    const key = `${event.workspaceId}\0${event.entityId}`;
    const list = byEntity.get(key) ?? [];
    list.push({ ...event, ...(event.payload !== undefined ? { payload: structuredClone(event.payload) } : {}) });
    byEntity.set(key, list);
    counts.accepted += 1;
    return "accepted";
  };

  return {
    ingest,
    ingestBatch: (events) => { for (const ev of events) ingest(ev); },
    snapshot: (workspaceId) => {
      const entities: CompactedEntity[] = [];
      let staleDropped = 0;
      let orphanPatchesDropped = 0;
      for (const events of byEntity.values()) {
        const sample = events[0];
        if (!sample || (workspaceId !== undefined && sample.workspaceId !== workspaceId)) continue;
        const merged = replayEntity(events, allowResurrection);
        staleDropped += merged.staleDropped;
        orphanPatchesDropped += merged.orphanPatchesDropped;
        if (merged.entity && (!merged.entity.deleted || includeTombstones)) entities.push(merged.entity);
      }
      entities.sort((a, b) => cmpLex(a.workspaceId, b.workspaceId) || cmpLex(a.entityId, b.entityId));
      return { entities, stats: { ...counts, staleDropped, orphanPatchesDropped } };
    },
  };
}

export function compactEvents(events: readonly DomainEvent[], options?: CompactorOptions & { readonly workspaceId?: string }): CompactionReport {
  const c = createEventCompactor(options);
  c.ingestBatch(events);
  return c.snapshot(options?.workspaceId);
}
