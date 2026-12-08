import type { Schedule, Work } from "./schedule.ts";

interface DeliveryResponse {
  readonly status: number;
  readonly retryAfter?: string;
}

export type DeliveryHandler = (work: Work, signal?: AbortSignal) => Promise<DeliveryResponse>;

export interface Tick {
  readonly delivered: number;
  readonly deferred: number;
  readonly failed: number;
}

function nextDue(header: string | undefined, now: number): number | undefined {
  if (header === undefined) {
    return undefined;
  }
  let candidate: number;
  if (/^\d+$/.test(header)) {
    candidate = now + Number(header) * 1000;
  } else {
    candidate = Date.parse(header);
  }
  return Number.isSafeInteger(candidate) ? Math.max(now, candidate) : undefined;
}

export class WebhookWorker {
  constructor(
    private readonly schedule: Schedule,
    private readonly deliver: DeliveryHandler,
    private readonly clock: () => number,
    private readonly maxAttempts = 4,
  ) {
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
      throw new RangeError("max attempts must be positive");
    }
  }

  async tick(limit: number, signal: AbortSignal): Promise<Tick> {
    signal.throwIfAborted();
    const batch = this.schedule.claim(this.clock(), limit);
    let delivered = 0;
    let deferred = 0;
    let failed = 0;
    for (const row of batch) {
      signal.throwIfAborted();
      const reply = await this.deliver(row);
      signal.throwIfAborted();
      const outcome = this.outcome(row, reply);
      this.schedule.settle(row.id, outcome);
      if (outcome === "delivered") {
        delivered++;
      } else if (outcome === "failed") {
        failed++;
      } else {
        deferred++;
      }
    }
    return { delivered, deferred, failed };
  }

  private outcome(row: Work, reply: DeliveryResponse): "delivered" | "failed" | number {
    if (reply.status >= 200 && reply.status < 300) {
      return "delivered";
    }
    if (row.attempts + 1 >= this.maxAttempts) {
      return "failed";
    }
    return this.clock() + 5_000;
  }
}
