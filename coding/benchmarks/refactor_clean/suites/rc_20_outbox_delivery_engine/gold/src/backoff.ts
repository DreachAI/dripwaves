import type { OutboxPolicy } from "./index.ts";

export function computeBackoffMs(attempt: number, policy?: OutboxPolicy): number {
  const base = policy?.baseDelayMs ?? 1000;
  const max = policy?.maxDelayMs ?? 60000;
  if (!Number.isSafeInteger(base) || base < 0) throw new RangeError("baseDelayMs must be a non-negative integer");
  if (!Number.isSafeInteger(max) || max < base) throw new RangeError("maxDelayMs must be an integer >= baseDelayMs");
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new RangeError("attempt must be a positive integer");
  if (base === 0) return 0;
  const scaled = BigInt(base) << BigInt(Math.min(attempt - 1, 60));
  return Number(scaled > BigInt(max) ? BigInt(max) : scaled);
}

const canonical = (v: unknown): unknown => {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(canonical);
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (val !== undefined) out[k] = canonical(val);
  }
  return out;
};

export const fingerprint = (topic: string, payload: Readonly<Record<string, unknown>>): string =>
  JSON.stringify({ topic, payload: canonical(payload) });
