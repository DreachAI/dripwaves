export type QuotaView = { used: number; remaining: number; at: number };
export type QuotaDecision = QuotaView & (
  { allowed: true } | { allowed: false; retryAt: number | null }
);
export type Quota = {
  take(tenant: string, cost: number, at: number): QuotaDecision;
  inspect(tenant: string, at: number): QuotaView;
};
export type Event = { at: number; cost: number };
export type Bucket = { latest: number; requests: Event[] };
export type Settings = { limit: number; windowMs: number };
