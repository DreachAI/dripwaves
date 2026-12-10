import { assertTime } from "./retry.ts";
export { finishAttempt } from "./retry.ts";
export type { AttemptResult, Delivery } from "./retry.ts";
import type { Delivery } from "./retry.ts";

export type WebhookEvent = { tenant: string; id: string; topic: string; createdAt: number };
export type Subscription = {
  tenant: string;
  id: string;
  endpoint: string;
  enabled: boolean;
  topics: readonly string[];
};
const FIRST_ATTEMPT = 1;
const ALL_TOPICS = "*";

export function planDeliveries(event: WebhookEvent, subscriptions: readonly Subscription[]): Delivery[] {
  assertTime(event.createdAt);
  const seen = new Set<string>();
  const deliveries: Delivery[] = [];
  for (const { tenant, id, endpoint, enabled, topics } of subscriptions) {
    if (tenant !== event.tenant || !enabled || seen.has(id)) continue;
    if (!topics.includes(event.topic) && !topics.includes(ALL_TOPICS)) continue;
    seen.add(id);
    deliveries.push({
      event: event.id,
      subscription: id,
      endpoint,
      attempt: FIRST_ATTEMPT,
      dueAt: event.createdAt,
    });
  }
  return deliveries;
}
