export interface Payload {
  readonly headline: string;
  readonly tags: readonly string[];
}

export interface Message {
  readonly id: string;
  readonly payload: Payload;
  readonly dueAt: number;
}

type State = "queued" | "claimed" | "delivered" | "dead_letter";
export type Outcome = "delivered" | "retry";

export interface Row extends Message {
  readonly state: State;
  readonly attempts: number;
  readonly stamp: number;
  readonly leaseUntil: number | null;
}

function copyPayload(payload: Payload): Payload {
  return { ...payload, tags: [...payload.tags] };
}

export class Outbox {
  private readonly rows = new Map<string, Row>();
  private nextStamp = 0;

  constructor(private readonly maxAttempts: number) {
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
      throw new RangeError("max attempts must be positive");
    }
  }

  enqueue(message: Message): void {
    if (!message.id.trim() || !Number.isSafeInteger(message.dueAt) || message.dueAt < 0 || this.rows.has(message.id)) {
      throw new RangeError("invalid or duplicate outbox row");
    }
    this.rows.set(message.id, {
      ...message, payload: copyPayload(message.payload), state: "queued", attempts: 0, stamp: 0, leaseUntil: null,
    });
  }

  read(id: string): Row | undefined {
    const row = this.rows.get(id);
    return row && { ...row, payload: copyPayload(row.payload) };
  }

  claim(now: number, limit: number, leaseMs: number): readonly Row[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(leaseMs) || leaseMs < 1) {
      throw new RangeError("positive limit and lease length required");
    }
    const ready = [...this.rows.values()].filter((row) =>
      (row.state === "queued" && row.dueAt <= now) || (row.state === "claimed" && (row.leaseUntil ?? Infinity) <= now));
    ready.sort((a, b) => a.dueAt - b.dueAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return ready.slice(0, limit).map((row) => {
      const claimed: Row = { ...row, state: "claimed", leaseUntil: now + leaseMs, stamp: ++this.nextStamp };
      this.rows.set(row.id, claimed);
      return { ...claimed, payload: copyPayload(claimed.payload) };
    });
  }

  settle(claim: Row, outcome: Outcome, nextDue: number): boolean {
    const row = this.rows.get(claim.id);
    if (row?.state !== "claimed" || row.stamp !== claim.stamp) {
      return false;
    }
    const attempts = row.attempts + 1;
    const state: State = outcome === "delivered" ? "delivered" : attempts >= this.maxAttempts ? "dead_letter" : "queued";
    this.rows.set(row.id, { ...row, attempts, state, leaseUntil: null, dueAt: state === "queued" ? nextDue : row.dueAt });
    return true;
  }

  release(batch: readonly Row[], now: number): void {
    for (const claim of batch) {
      const row = this.rows.get(claim.id);
      if (row?.state === "claimed" && row.stamp === claim.stamp) {
        this.rows.set(row.id, { ...row, dueAt: now, state: "queued", leaseUntil: null });
      }
    }
  }
}
