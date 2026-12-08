import { WindowCache } from "./cache.ts";
import { WindowClock } from "./clock.ts";
import { QuotaDecider } from "./decider.ts";
import type { Quota, QuotaDecision, QuotaView, Settings } from "./model.ts";
export type { Quota, QuotaDecision, QuotaView } from "./model.ts";

function checkTenantTime(tenant: string, at: number, windowMs: number): void {
  if (typeof tenant !== "string" || tenant.length === 0) {
    throw new RangeError("BAD_TENANT");
  }
  if (!Number.isSafeInteger(at) || at < 0 || at > Number.MAX_SAFE_INTEGER - windowMs) {
    throw new RangeError("BAD_TIME");
  }
}
class CachedQuota implements Quota {
  private readonly settings: Settings;
  private readonly cache = new WindowCache();
  private readonly clock = new WindowClock();
  private readonly decider = new QuotaDecider();

  constructor(settings: Settings) {
    this.settings = settings;
  }
  inspect(tenant: string, at: number): QuotaView {
    checkTenantTime(tenant, at, this.settings.windowMs);
    const bucket = this.cache.get(tenant);
    const effective = this.clock.tick(bucket, at, this.settings.windowMs);
    return this.decider.view(bucket, this.settings.limit, effective);
  }
  take(tenant: string, cost: number, at: number): QuotaDecision {
    checkTenantTime(tenant, at, this.settings.windowMs);
    if (!Number.isSafeInteger(cost) || cost < 0) {
      throw new RangeError("BAD_COST");
    }
    const bucket = this.cache.get(tenant);
    const effective = this.clock.tick(bucket, at, this.settings.windowMs);
    return this.decider.take(bucket, this.settings, cost, effective);
  }
}
export function createQuota(limit = 10, windowMs = 60_000): Quota {
  const validLimit = Number.isSafeInteger(limit) && limit > 0;
  const validWindow = Number.isSafeInteger(windowMs) && windowMs > 0;
  if (!validLimit || !validWindow) {
    throw new RangeError("BAD_SETTINGS");
  }
  const settings: Settings = {
    limit: limit,
    windowMs: windowMs,
  };
  return new CachedQuota(settings);
}
