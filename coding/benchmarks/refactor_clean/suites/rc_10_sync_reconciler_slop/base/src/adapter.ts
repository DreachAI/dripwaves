import type { Entry, Side, Snapshot } from "./model.ts";

export class SnapshotAdapter {
  build(tenant: string, rows: readonly Entry[], side: Side): Snapshot {
    const index = new Map<string, Entry>();
    for (const row of rows) {
      if (row.tenant === tenant) {
        const id = row.id;
        if (!id) {
          throw new RangeError(`BAD_ID:${side}`);
        }
        if (index.has(id)) {
          throw new RangeError(`DUPLICATE:${side}:${id}`);
        }
        if (!Number.isSafeInteger(row.revision) || row.revision < 0) {
          throw new RangeError(`REVISION:${side}:${id}`);
        }
        const entry = {
          tenant: row.tenant,
          id: row.id,
          revision: row.revision,
          value: row.value,
        };
        index.set(id, entry);
      }
    }
    return index;
  }
}
