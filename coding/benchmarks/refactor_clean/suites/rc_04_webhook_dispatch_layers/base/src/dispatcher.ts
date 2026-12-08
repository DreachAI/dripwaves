import type { Delivery, Subscription, WebhookEvent } from "./model.ts";

export class EnvelopeDispatcher {
  create(message: WebhookEvent, recipient: Subscription): Delivery {
    const attemptNumber = 1;
    const scheduled = message.createdAt;
    const envelope: Delivery = {
      event: message.id,
      subscription: recipient.id,
      endpoint: recipient.endpoint,
      attempt: attemptNumber,
      dueAt: scheduled,
    };
    return envelope;
  }
}
