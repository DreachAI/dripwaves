import { LogCompactionEngine } from "./compactor.ts";
import type {
  CompactedEntity,
  CompactionReport,
  CompactionStats,
  CompactorOptions,
  DomainEvent,
  EventCompactor,
  EventKind,
} from "./ingestion.ts";

export type {
  CompactedEntity,
  CompactionReport,
  CompactionStats,
  CompactorOptions,
  DomainEvent,
  EventCompactor,
  EventKind,
};

export function createEventCompactor(options?: CompactorOptions): EventCompactor {
  return new LogCompactionEngine(options);
}

export function compactEvents(
  events: readonly DomainEvent[],
  options?: CompactorOptions & { readonly workspaceId?: string },
): CompactionReport {
  const compactor = createEventCompactor(options);
  compactor.ingestBatch(events);
  return compactor.snapshot(options?.workspaceId);
}
