import { RevisionManager } from "./versions.ts";
import type { Comparison, Conflict, Entry, Policy } from "./model.ts";

export class ConflictOverride {
  winner(local: Entry, remote: Entry, policy: Policy): Conflict["winner"] {
    if (policy === "local") {
      return "local";
    }
    if (policy === "remote") {
      return "remote";
    }
    if (local.revision > remote.revision) {
      return "local";
    }
    return "remote";
  }
}
export class MergeEngine {
  private readonly revisions = new RevisionManager();
  private readonly override = new ConflictOverride();

  private choose(comparison: Comparison, local: Entry, remote: Entry, policy: Policy): { entry: Entry; conflict: Conflict } {
    const winner = this.override.winner(local, remote, policy);
    const revision = this.revisions.resolve(comparison);
    const selected = winner === "local" ? local : remote;
    return {
      entry: {
        tenant: selected.tenant,
        id: comparison.id,
        revision: revision,
        value: selected.value,
      },
      conflict: { id: comparison.id, winner: winner, revision: revision },
    };
  }
  merge(comparison: Comparison, policy: Policy): { entry?: Entry; conflict?: Conflict } {
    this.revisions.verify(comparison);
    const { base, local, remote } = comparison;
    const revision = this.revisions.combined(comparison);
    if (local && remote) {
      if (local.value === remote.value) {
        return { entry: { ...local, revision: revision } };
      }
      let localChanged = true;
      let remoteChanged = true;
      if (base) {
        localChanged = local.value !== base.value;
        remoteChanged = remote.value !== base.value;
      }
      if (localChanged && remoteChanged) {
        return this.choose(comparison, local, remote, policy);
      }
      if (localChanged) {
        return { entry: { ...local, revision: revision } };
      }
      return { entry: { ...remote, revision: revision } };
    } else if (local) {
      return { entry: { ...local, revision: revision } };
    } else if (remote) {
      return { entry: { ...remote, revision: revision } };
    } else if (base) {
      return { entry: { ...base, revision: revision } };
    }
    return {};
  }
}
