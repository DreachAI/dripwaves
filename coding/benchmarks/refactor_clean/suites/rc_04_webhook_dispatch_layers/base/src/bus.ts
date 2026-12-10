import type { DispatchContext, Delivery } from "./model.ts";
import { RecipientManager } from "./manager.ts";
import { EnvelopeDispatcher } from "./dispatcher.ts";

export class RoutingBus {
  constructor(
    privateManager: RecipientManager,
    privateDispatcher: EnvelopeDispatcher,
  ) {
    this.manager = privateManager;
    this.dispatcher = privateDispatcher;
  }
  private readonly manager: RecipientManager;
  private readonly dispatcher: EnvelopeDispatcher;

  forward(context: DispatchContext): Delivery[] {
    const recipients = this.manager.collect(context);
    const jobs: Delivery[] = [];
    for (const recipient of recipients) {
      const task = this.dispatcher.create(context.message, recipient);
      jobs.push(task);
    }
    return jobs;
  }
}
