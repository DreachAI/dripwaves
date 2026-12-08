import type { Job, JobBatch } from "./batch.ts";

export interface Reply {
  readonly status: number;
  readonly retryAfter?: string;
}

export interface Transport {
  fetch(job: Job, signal?: AbortSignal): Promise<Reply>;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  now(): number;
}

export interface DeliverySummary {
  delivered: number;
  failed: number;
}

function secondsToMs(header: string | undefined, now: number): number | undefined {
  if (!header) {
    return undefined;
  }
  if (/^\d+$/.test(header)) {
    const ms = Number(header) * 1000;
    return Number.isSafeInteger(ms) ? ms : undefined;
  }
  const time = Date.parse(header);
  return Number.isFinite(time) ? Math.max(0, time - now) : undefined;
}

export class BatchSender {
  constructor(
    private readonly batch: JobBatch,
    private readonly transport: Transport,
    private readonly maxAttempts = 3,
  ) {
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
      throw new RangeError("maxAttempts must be a positive integer");
    }
  }

  async drain(limit: number, signal: AbortSignal): Promise<DeliverySummary> {
    signal.throwIfAborted();
    const jobs = this.batch.claim(limit);
    const summary: DeliverySummary = { delivered: 0, failed: 0 };
    try {
      for (const job of jobs) {
        const state = await this.deliver(job, signal);
        signal.throwIfAborted();
        this.batch.settle(job.id, state);
        summary[state]++;
      }
      return summary;
    } finally {
      this.batch.release(jobs);
    }
  }

  private async deliver(job: Job, signal: AbortSignal): Promise<keyof DeliverySummary> {
    for (let attempt = 1; ; attempt++) {
      signal.throwIfAborted();
      const reply = await this.transport.fetch(job, signal);
      if (reply.status >= 200 && reply.status < 300) {
        return "delivered";
      }
      const throttled = reply.status === 429;
      const temporary = reply.status >= 500 && reply.status < 600;
      if ((!throttled && !temporary) || attempt >= this.maxAttempts) {
        return "failed";
      }
      const delay = throttled ? secondsToMs(reply.retryAfter, this.transport.now()) : undefined;
      await this.transport.sleep(delay ?? 100 * attempt, signal);
    }
  }
}
