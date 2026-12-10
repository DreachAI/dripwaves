import type { CompactedEntity, DomainEvent } from "./index.ts";

const cmpLex = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const canonical = (value: unknown): unknown => {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonical);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value).sort(([a], [b]) => cmpLex(a, b))) {
    if (v !== undefined) out[k] = canonical(v);
  }
  return out;
};

export const fingerprint = (ev: DomainEvent): string =>
  JSON.stringify({ entityId: ev.entityId, seq: ev.seq, kind: ev.kind, payload: ev.payload === undefined ? null : canonical(ev.payload) });

export function replayEntity(events: readonly DomainEvent[], allowResurrection: boolean) {
  const ordered = [...events].sort((a, b) => (a.seq - b.seq) || (a.timestampMs - b.timestampMs) || cmpLex(a.eventId, b.eventId));
  const first = ordered[0];
  if (!first) return { entity: null, staleDropped: 0, orphanPatchesDropped: 0 };

  let alive = false;
  let hasState = false;
  let tombstoned = false;
  let deletedAtSeq: number | null = null;
  let data: Record<string, unknown> = {};
  let versionSeq = 0;
  let updatedAtMs = 0;
  let staleDropped = 0;
  let orphanPatchesDropped = 0;

  for (const ev of ordered) {
    if ((deletedAtSeq !== null && ev.seq <= deletedAtSeq) || (tombstoned && !allowResurrection)) {
      staleDropped += 1;
      continue;
    }
    if (ev.kind === "delete") {
      alive = false; hasState = true; tombstoned = true; deletedAtSeq = ev.seq; data = {}; versionSeq = ev.seq; updatedAtMs = ev.timestampMs;
    } else if (ev.kind === "upsert") {
      alive = true; hasState = true; data = ev.payload ? structuredClone({ ...ev.payload }) : {}; versionSeq = ev.seq; updatedAtMs = ev.timestampMs;
    } else if (!alive) {
      orphanPatchesDropped += 1;
    } else {
      if (ev.payload) {
        for (const [k, v] of Object.entries(ev.payload)) {
          if (v === null) delete data[k];
          else if (v !== undefined) data[k] = structuredClone(v);
        }
      }
      versionSeq = ev.seq; updatedAtMs = ev.timestampMs;
    }
  }
  const entity: CompactedEntity | null = hasState
    ? { workspaceId: first.workspaceId, entityId: first.entityId, deleted: !alive, versionSeq, updatedAtMs, data: alive ? structuredClone(data) : null }
    : null;
  return { entity, staleDropped, orphanPatchesDropped };
}
