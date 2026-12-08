import {
  EventIngestionValidator,
  type CompactedEntity,
  type CompactionReport,
  type CompactorOptions,
  type DomainEvent,
  type EventCompactor,
} from "./ingestion.ts";
import { EntityStateMerger } from "./merger.ts";
import { DeduplicationWindowBuffer } from "./windowBuffer.ts";

export class LogCompactionEngine implements EventCompactor {
  private readonly validator = new EventIngestionValidator();
  private readonly buffer: DeduplicationWindowBuffer;
  private readonly merger: EntityStateMerger;
  private readonly includeTombstones: boolean;

  public constructor(options?: CompactorOptions) {
    this.buffer = new DeduplicationWindowBuffer(options?.retentionMs);
    this.merger = new EntityStateMerger(options?.allowResurrection ?? true);
    this.includeTombstones = options?.includeTombstones ?? false;
  }

  public ingest(event: DomainEvent): "accepted" | "duplicate" | "conflict" | "expired" {
    this.validator.validate(event);
    return this.buffer.add(event);
  }

  public ingestBatch(events: readonly DomainEvent[]): void {
    for (const event of events) {
      this.ingest(event);
    }
  }

  public snapshot(workspaceId?: string): CompactionReport {
    const entities: CompactedEntity[] = [];
    let staleDropped = 0;
    let orphanPatchesDropped = 0;
    for (const [, events] of this.buffer.entries()) {
      const sample = events[0];
      if (sample === undefined) continue;
      if (workspaceId !== undefined && sample.workspaceId !== workspaceId) continue;
      const merged = this.merger.mergeEvents(events);
      staleDropped += merged.staleDropped;
      orphanPatchesDropped += merged.orphanPatchesDropped;
      if (merged.entity !== null && (!merged.entity.deleted || this.includeTombstones)) {
        entities.push(merged.entity);
      }
    }
    entities.sort((a, b) => {
      if (a.workspaceId !== b.workspaceId) return a.workspaceId < b.workspaceId ? -1 : 1;
      return a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0;
    });
    return {
      entities,
      stats: {
        ingested: this.buffer.ingested,
        accepted: this.buffer.accepted,
        duplicatesDropped: this.buffer.duplicatesDropped,
        conflictsRejected: this.buffer.conflictsRejected,
        expiredDropped: this.buffer.expiredDropped,
        staleDropped,
        orphanPatchesDropped,
      },
    };
  }
}
