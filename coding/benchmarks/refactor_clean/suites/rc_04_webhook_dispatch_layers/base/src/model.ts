export type WebhookEvent = { tenant: string; id: string; topic: string; createdAt: number };
export type Subscription = {
  tenant: string;
  id: string;
  endpoint: string;
  enabled: boolean;
  topics: readonly string[];
};
export type Delivery = {
  event: string;
  subscription: string;
  endpoint: string;
  attempt: number;
  dueAt: number;
};
export type AttemptResult =
  | { state: "delivered" }
  | { state: "failed" }
  | { state: "retry"; delivery: Delivery };
export interface DispatchContext {
  message: WebhookEvent;
  registry: readonly Subscription[];
}
