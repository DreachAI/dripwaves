export type Delivery = {
  event: string;
  subscription: string;
  endpoint: string;
  attempt: number;
  dueAt: number;
};
export type AttemptResult =
  | { state: "delivered" }
  | { state: "failed" }
  | { state: "retry"; delivery: Delivery };

const retry = {
  attempts: 5,
  backoff: [2_000, 4_000, 8_000, 8_000],
  maxHint: 30_000,
  transient: [0, 408, 429],
};
export function assertTime(time: number): void {
  if (!Number.isSafeInteger(time) || time < 0) throw new RangeError("BAD_TIME");
}
export function finishAttempt(job: Delivery, code: number, now: number, retryAfterMs?: number): AttemptResult {
  assertTime(now);
  const httpCode = Number.isInteger(code);
  if (httpCode && code >= 200 && code <= 299) return { state: "delivered" };
  const transient = retry.transient.includes(code) || (httpCode && code >= 500 && code <= 599);
  if (!transient || job.attempt >= retry.attempts || !Number.isInteger(job.attempt)) return { state: "failed" };
  const backoff = retry.backoff[job.attempt - 1];
  if (backoff === undefined) return { state: "failed" };
  const hint = retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0
    ? Math.min(Math.floor(retryAfterMs), retry.maxHint)
    : 0;
  const dueAt = Math.max(job.dueAt, now) + Math.max(backoff, hint);
  return {
    state: "retry",
    delivery: { ...job, attempt: job.attempt + 1, dueAt },
  };
}
