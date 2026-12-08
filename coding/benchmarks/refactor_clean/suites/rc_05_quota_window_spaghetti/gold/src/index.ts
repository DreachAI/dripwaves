export type QuotaView = { used: number; remaining: number; at: number };
export type QuotaDecision = QuotaView & (
  { allowed: true } | { allowed: false; retryAt: number | null }
);
export type Quota = {
  take(tenant: string, cost: number, at: number): QuotaDecision;
  inspect(tenant: string, at: number): QuotaView;
};
type Request = { at: number; cost: number };
type Window = { at: number; requests: Request[] };
const defaults = { limit: 10, windowMs: 60_000 };
const isNonnegativeInteger = (n: number) => Number.isSafeInteger(n) && n >= 0;

export function createQuota(limit = defaults.limit, windowMs = defaults.windowMs): Quota {
  if (!isNonnegativeInteger(limit) || !isNonnegativeInteger(windowMs) || !limit || !windowMs) {
    throw new RangeError("BAD_SETTINGS");
  }
  const windows = new Map<string, Window>();
  function validate(tenant: string, at: number): void {
    if (typeof tenant !== "string" || tenant.length === 0) throw new RangeError("BAD_TENANT");
    if (!isNonnegativeInteger(at) || at > Number.MAX_SAFE_INTEGER - windowMs) {
      throw new RangeError("BAD_TIME");
    }
  }
  function advance(tenant: string, proposed: number): Window {
    const current = windows.get(tenant);
    const at = Math.max(proposed, current?.at ?? 0);
    const window: Window = {
      at,
      requests: current?.requests.filter(request => request.at > at - windowMs) ?? [],
    };
    windows.set(tenant, window);
    return window;
  }
  function view(window: Window): QuotaView {
    const used = window.requests.reduce((sum, request) => sum + request.cost, 0);
    return { at: window.at, used, remaining: limit - used };
  }
  function nextSlot(window: Window, needed: number): number | null {
    for (const request of window.requests) {
      needed -= request.cost;
      if (needed <= 0) return request.at + windowMs;
    }
    return null;
  }
  return {
    inspect(tenant, at) {
      validate(tenant, at);
      return view(advance(tenant, at));
    },
    take(tenant, cost, at) {
      validate(tenant, at);
      if (!isNonnegativeInteger(cost)) throw new RangeError("BAD_COST");
      const window = advance(tenant, at);
      const current = view(window);
      if (cost > current.remaining) {
        const retryAt = cost > limit ? null : nextSlot(window, cost - current.remaining);
        return { ...current, allowed: false, retryAt };
      }
      if (cost > 0) window.requests.push({ at: window.at, cost });
      return { at: window.at, used: current.used + cost, remaining: current.remaining - cost, allowed: true };
    },
  };
}
