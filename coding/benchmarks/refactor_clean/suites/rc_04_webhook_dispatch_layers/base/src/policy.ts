import type { AttemptResult, Delivery } from "./model.ts";

function retryDelay(delivery: Delivery, retryAfterMs: number | undefined): number {
  const exponential = Math.min(8_000, 2_000 * 2 ** (delivery.attempt - 1));
  if (retryAfterMs === undefined || !Number.isFinite(retryAfterMs) || retryAfterMs < 0) {
    return exponential;
  }
  const requestedDelay = Math.floor(retryAfterMs);
  if (requestedDelay > 30_000) {
    return Math.max(exponential, 30_000);
  }
  return Math.max(exponential, requestedDelay);
}
export class AttemptClassifier {
  classify(delivery: Delivery, code: number, now: number, retryAfterMs?: number): AttemptResult {
    if (!Number.isSafeInteger(now) || now < 0) {
      throw new RangeError("BAD_TIME");
    }
    if (code >= 200 && code <= 299 && Number.isInteger(code)) {
      return { state: "delivered" };
    }
    const isTransient = code === 0 || code === 408 || code === 429 || (
      Number.isInteger(code) && code >= 500 && code <= 599
    );
    if (!isTransient) {
      return { state: "failed" };
    }
    if (!Number.isInteger(delivery.attempt) || delivery.attempt < 1 || delivery.attempt >= 5) {
      return { state: "failed" };
    }
    const delay = retryDelay(delivery, retryAfterMs);
    const retryAt = Math.max(delivery.dueAt, now) + delay;
    return {
      state: "retry",
      delivery: { ...delivery, attempt: delivery.attempt + 1, dueAt: retryAt },
    };
  }
}
