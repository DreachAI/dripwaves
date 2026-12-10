import { RoutingBus } from "./bus.ts";
import { EnvelopeDispatcher } from "./dispatcher.ts";
import { RecipientManager } from "./manager.ts";
import { AttemptClassifier } from "./policy.ts";
import type { AttemptResult, Delivery, Subscription, WebhookEvent } from "./model.ts";
export type { AttemptResult, Delivery, Subscription, WebhookEvent } from "./model.ts";

class WebhookPublisher {
  private readonly bus = new RoutingBus(new RecipientManager(), new EnvelopeDispatcher());

  publish(message: WebhookEvent, registry: readonly Subscription[]): Delivery[] {
    if (!Number.isSafeInteger(message.createdAt) || message.createdAt < 0) {
      throw new RangeError("BAD_TIME");
    }
    const context = { message: message, registry: registry };
    return this.bus.forward(context);
  }
}
export function planDeliveries(event: WebhookEvent, subscriptions: readonly Subscription[]): Delivery[] {
  const publisher = new WebhookPublisher();
  return publisher.publish(event, subscriptions);
}
export function finishAttempt(job: Delivery, code: number, now: number, retryAfterMs?: number): AttemptResult {
  const classifier = new AttemptClassifier();
  return classifier.classify(job, code, now, retryAfterMs);
}
