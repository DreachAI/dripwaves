import type { DagJob, DagRunOptions } from "./types.ts";

export class ExponentialRetryPolicy {
  private readonly retryIf: ((error: unknown, attempt: number, job: DagJob) => boolean) | undefined;
  private readonly sleepFn: ((ms: number) => Promise<void>) | undefined;
  public constructor(options?: DagRunOptions) { this.retryIf = options?.retryIf; this.sleepFn = options?.sleep; }

  public getMaxAttempts(job: DagJob): number {
    const raw = job.maxAttempts ?? 1;
    if (!Number.isSafeInteger(raw) || raw < 1) throw new RangeError(`Invalid maxAttempts for job ${job.id}`);
    return raw;
  }

  public shouldRetry(error: unknown, attempt: number, job: DagJob): boolean {
    if (attempt >= this.getMaxAttempts(job)) return false;
    return this.retryIf !== undefined ? this.retryIf(error, attempt, job) : true;
  }

  public async waitBeforeRetry(attempt: number, job: DagJob): Promise<void> {
    const base = job.baseDelayMs ?? 0;
    if (base > 0 && this.sleepFn !== undefined) await this.sleepFn(base * Math.pow(2, attempt - 1));
  }
}
