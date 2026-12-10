export type EventKind = "upsert" | "patch" | "delete";

export interface DomainEvent {
  readonly eventId: string;
  readonly workspaceId: string;
  readonly entityId: string;
  readonly seq: number;
  readonly timestampMs: number;
  readonly kind: EventKind;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export interface CompactedEntity {
  readonly workspaceId: string;
  readonly entityId: string;
  readonly deleted: boolean;
  readonly versionSeq: number;
  readonly updatedAtMs: number;
  readonly data: Readonly<Record<string, unknown>> | null;
}

export interface CompactionStats {
  readonly ingested: number;
  readonly accepted: number;
  readonly duplicatesDropped: number;
  readonly conflictsRejected: number;
  readonly expiredDropped: number;
  readonly staleDropped: number;
  readonly orphanPatchesDropped: number;
}

export interface CompactionReport {
  readonly entities: readonly CompactedEntity[];
  readonly stats: CompactionStats;
}

export interface CompactorOptions {
  readonly retentionMs?: number;
  readonly allowResurrection?: boolean;
  readonly includeTombstones?: boolean;
}

export interface EventCompactor {
  ingest(event: DomainEvent): "accepted" | "duplicate" | "conflict" | "expired";
  ingestBatch(events: readonly DomainEvent[]): void;
  snapshot(workspaceId?: string): CompactionReport;
}

export class EventIngestionValidator {
  public validate(event: DomainEvent): void {
    if (event.eventId.trim().length === 0) throw new RangeError("eventId must be non-empty");
    if (event.workspaceId.trim().length === 0) throw new RangeError("workspaceId must be non-empty");
    if (event.entityId.trim().length === 0) throw new RangeError("entityId must be non-empty");
    if (!Number.isSafeInteger(event.seq) || event.seq < 1) throw new RangeError("seq must be a positive integer");
    if (!Number.isSafeInteger(event.timestampMs) || event.timestampMs < 0) throw new RangeError("timestampMs must be a non-negative integer");
  }
}
