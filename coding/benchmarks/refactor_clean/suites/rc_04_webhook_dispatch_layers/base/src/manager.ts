import type { DispatchContext, Subscription } from "./model.ts";

export class RecipientManager {
  private matches(subscription: Subscription, context: DispatchContext): boolean {
    if (subscription.tenant !== context.message.tenant) {
      return false;
    }
    if (!subscription.enabled) {
      return false;
    }
    if (subscription.topics.includes("*")) {
      return true;
    }
    return subscription.topics.includes(context.message.topic);
  }
  collect(context: DispatchContext): Subscription[] {
    const seen = new Set<string>();
    const output: Subscription[] = [];
    for (const subscription of context.registry) {
      if (this.matches(subscription, context)) {
        if (!seen.has(subscription.id)) {
          seen.add(subscription.id);
          output.push(subscription);
        }
      }
    }
    return output;
  }
}
