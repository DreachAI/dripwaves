import type { Message, Outbox, Outcome } from "./store.ts";

export class DeliveryTimeout extends Error {}

export interface Delivery extends Message {
  readonly idempotencyKey: string;
}

export interface Timing {
  readonly leaseMs: number;
  readonly retryMs: number;
}

type Handler = (delivery: Delivery, signal: AbortSignal) => Promise<Outcome>;

export class OutboxWorker {
  constructor(
    private readonly store: Outbox,
    private readonly handler: Handler,
    private readonly clock: () => number,
    private readonly timing: Timing,
  ) {
    if (!Number.isSafeInteger(timing.retryMs) || timing.retryMs < 0) {
      throw new RangeError("retry delay must be nonnegative");
    }
  }

  async drain(limit: number, signal: AbortSignal): Promise<number> {
    if (signal.aborted) {
      return 0;
    }
    const claims = this.store.claim(this.clock(), limit, this.timing.leaseMs);
    let settled = 0;
    try {
      for (const claim of claims) {
        if (signal.aborted) {
          break;
        }
        let outcome: Outcome;
        try {
          const { id, payload, dueAt } = claim;
          outcome = await this.handler({ id, payload, dueAt, idempotencyKey: id }, signal);
        } catch (error) {
          if (!(error instanceof DeliveryTimeout)) {
            throw error;
          }
          outcome = "retry";
        }
        if (this.store.settle(claim, outcome, this.clock() + this.timing.retryMs)) {
          settled++;
        }
      }
      return settled;
    } finally {
      this.store.release(claims, this.clock());
    }
  }
}
