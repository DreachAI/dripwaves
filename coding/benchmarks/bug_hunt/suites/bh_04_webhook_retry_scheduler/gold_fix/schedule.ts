export type QueueState = "scheduled" | "claimed" | "delivered" | "failed";

export interface Work {
  readonly id: string;
  readonly event: string;
  readonly dueAt: number;
  readonly attempts: number;
  readonly state: QueueState;
}

export class Schedule {
  private readonly rows = new Map<string, Work>();

  enqueue(id: string, event: string, dueAt: number): void {
    if (!id.trim() || !event.trim() || !Number.isSafeInteger(dueAt) || dueAt < 0 || this.rows.has(id)) {
      throw new RangeError("invalid or duplicate scheduled delivery");
    }
    this.rows.set(id, { id, event, dueAt, attempts: 0, state: "scheduled" });
  }

  read(id: string): Work | undefined {
    const row = this.rows.get(id);
    return row && { ...row };
  }

  claim(now: number, max: number): readonly Work[] {
    if (!Number.isSafeInteger(max) || max < 1) {
      throw new RangeError("batch size must be positive");
    }
    const ready = [...this.rows.values()].filter((row) => row.state === "scheduled" && row.dueAt <= now);
    ready.sort((a, b) => a.dueAt - b.dueAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return ready.slice(0, max).map((row) => {
      const claimed: Work = { ...row, state: "claimed" };
      this.rows.set(row.id, claimed);
      return { ...claimed };
    });
  }

  settle(id: string, outcome: "delivered" | "failed" | number): void {
    const row = this.rows.get(id);
    if (!row || row.state !== "claimed") {
      throw new RangeError("delivery is not claimed");
    }
    this.rows.set(id, typeof outcome === "number"
      ? { ...row, attempts: row.attempts + 1, dueAt: outcome, state: "scheduled" }
      : { ...row, attempts: row.attempts + 1, state: outcome });
  }

  release(rows: readonly Work[], now: number): void {
    for (const { id } of rows) {
      const row = this.rows.get(id);
      if (row?.state === "claimed") {
        this.rows.set(id, { ...row, state: "scheduled", dueAt: now });
      }
    }
  }
}
