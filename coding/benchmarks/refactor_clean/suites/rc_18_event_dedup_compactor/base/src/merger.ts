import type { CompactedEntity, DomainEvent } from "./ingestion.ts";

export interface EntityMergeResult {
  readonly entity: CompactedEntity | null;
  readonly staleDropped: number;
  readonly orphanPatchesDropped: number;
}

export class EntityStateMerger {
  private readonly allowResurrection: boolean;

  public constructor(allowResurrection: boolean) {
    this.allowResurrection = allowResurrection;
  }

  public mergeEvents(events: readonly DomainEvent[]): EntityMergeResult {
    const ordered = [...events].sort((a, b) => {
      if (a.seq !== b.seq) return a.seq - b.seq;
      if (a.timestampMs !== b.timestampMs) return a.timestampMs - b.timestampMs;
      return a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0;
    });
    let alive = false;
    let hasState = false;
    let tombstoned = false;
    let deletedAtSeq: number | null = null;
    let data: Record<string, unknown> = {};
    let versionSeq = 0;
    let updatedAtMs = 0;
    let staleDropped = 0;
    let orphanPatchesDropped = 0;
    const first = ordered[0];
    if (first === undefined) return { entity: null, staleDropped: 0, orphanPatchesDropped: 0 };

    for (const ev of ordered) {
      if (deletedAtSeq !== null && ev.seq <= deletedAtSeq) {
        staleDropped += 1;
        continue;
      }
      if (tombstoned && !this.allowResurrection) {
        staleDropped += 1;
        continue;
      }
      if (ev.kind === "delete") {
        alive = false;
        hasState = true;
        tombstoned = true;
        deletedAtSeq = ev.seq;
        data = {};
        versionSeq = ev.seq;
        updatedAtMs = ev.timestampMs;
      } else if (ev.kind === "upsert") {
        alive = true;
        hasState = true;
        data = ev.payload !== undefined ? structuredClone({ ...ev.payload }) : {};
        versionSeq = ev.seq;
        updatedAtMs = ev.timestampMs;
      } else {
        if (!alive) {
          orphanPatchesDropped += 1;
          continue;
        }
        if (ev.payload !== undefined) {
          for (const [k, rawVal] of Object.entries(ev.payload)) {
            if (rawVal === null) {
              delete data[k];
            } else if (rawVal !== undefined) {
              data[k] = structuredClone(rawVal);
            }
          }
        }
        versionSeq = ev.seq;
        updatedAtMs = ev.timestampMs;
      }
    }

    if (!hasState) return { entity: null, staleDropped, orphanPatchesDropped };
    return {
      entity: {
        workspaceId: first.workspaceId,
        entityId: first.entityId,
        deleted: !alive,
        versionSeq,
        updatedAtMs,
        data: alive ? structuredClone(data) : null,
      },
      staleDropped,
      orphanPatchesDropped,
    };
  }
}
