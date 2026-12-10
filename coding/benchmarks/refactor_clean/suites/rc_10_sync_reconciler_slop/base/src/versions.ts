import type { Comparison } from "./model.ts";

export class RevisionManager {
  verify(comparison: Comparison): void {
    if (comparison.base) {
      const baseline = comparison.base;
      const local = comparison.local;
      if (local) {
        if (local.revision < baseline.revision) {
          throw new RangeError(`STALE:local:${local.id}`);
        }
        if (local.revision === baseline.revision && local.value !== baseline.value) {
          throw new RangeError(`STALE:local:${local.id}`);
        }
      }
      const remote = comparison.remote;
      if (remote) {
        if (remote.revision < baseline.revision) {
          throw new RangeError(`STALE:remote:${remote.id}`);
        }
        if (remote.revision === baseline.revision && remote.value !== baseline.value) {
          throw new RangeError(`STALE:remote:${remote.id}`);
        }
      }
    }
  }
  combined(comparison: Comparison): number {
    const base = comparison.base?.revision ?? 0;
    const local = comparison.local?.revision ?? 0;
    const remote = comparison.remote?.revision ?? 0;
    return Math.max(Math.max(local, remote), base);
  }
  resolve(comparison: Comparison): number {
    const max = this.combined(comparison);
    if (max === Number.MAX_SAFE_INTEGER) {
      throw new RangeError(`OVERFLOW:${comparison.id}`);
    }
    return max + 1;
  }
}
