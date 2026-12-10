import { SnapshotAdapter } from "./adapter.ts";
import { MergeEngine } from "./merge.ts";
import type { Conflict, Entry, Input, Reconciled, Snapshot } from "./model.ts";

class IndexSupervisor {
  keys(base: Snapshot, local: Snapshot, remote: Snapshot): string[] {
    const all = new Set<string>();
    for (const id of base.keys()) {
      all.add(id);
    }
    for (const id of local.keys()) {
      if (!all.has(id)) {
        all.add(id);
      }
    }
    for (const id of remote.keys()) {
      if (!all.has(id)) {
        all.add(id);
      }
    }
    const sorted = [...all];
    sorted.sort();
    return sorted;
  }
}
export class SyncOrchestrator {
  private readonly adapter = new SnapshotAdapter();
  private readonly supervisor = new IndexSupervisor();
  private readonly merger = new MergeEngine();

  calculate(input: Input): Reconciled {
    const baseline = this.adapter.build(input.tenant, input.base, "base");
    const branch = this.adapter.build(input.tenant, input.local, "local");
    const upstream = this.adapter.build(input.tenant, input.remote, "remote");
    const keys = this.supervisor.keys(baseline, branch, upstream);
    const entries: Entry[] = [];
    const conflicts: Conflict[] = [];
    for (const id of keys) {
      const comparison = { id: id, base: baseline.get(id), local: branch.get(id), remote: upstream.get(id) };
      const result = this.merger.merge(comparison, input.policy);
      if (result.entry !== undefined) {
        entries.push(result.entry);
      }
      if (result.conflict !== undefined) {
        conflicts.push(result.conflict);
      }
    }
    return { entries: entries, conflicts: conflicts };
  }
}
