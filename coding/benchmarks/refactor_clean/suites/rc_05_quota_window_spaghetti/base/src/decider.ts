import type { Bucket, QuotaDecision, QuotaView, Settings } from "./model.ts";

export class QuotaDecider {
  view(bucket: Bucket, limit: number, effective: number): QuotaView {
    let total = 0;
    for (const request of bucket.requests) {
      total = total + request.cost;
    }
    const remaining = limit - total;
    return {
      at: effective,
      remaining: remaining,
      used: total,
    };
  }
  take(bucket: Bucket, settings: Settings, cost: number, effective: number): QuotaDecision {
    const current = this.view(bucket, settings.limit, effective);
    if (cost <= current.remaining) {
      if (cost > 0) {
        bucket.requests.push({ at: effective, cost: cost });
      }
      return {
        at: current.at,
        remaining: current.remaining - cost,
        used: current.used + cost,
        allowed: true,
      };
    }
    let retryAt: number | null = null;
    if (cost <= settings.limit) {
      let available = current.remaining;
      for (const previous of bucket.requests) {
        available = available + previous.cost;
        if (available >= cost) {
          retryAt = previous.at + settings.windowMs;
          break;
        }
      }
    }
    return {
      ...current,
      allowed: false,
      retryAt: retryAt,
    };
  }
}
