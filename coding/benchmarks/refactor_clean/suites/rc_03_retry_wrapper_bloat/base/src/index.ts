import { runBilling as billing } from "./billing.ts";
import { runCatalog as catalog } from "./catalog.ts";
import { runNotifications as notifications } from "./notifications.ts";
import type { Operation, RetryOptions } from "./transport.ts";
export type { Operation, RetryOptions } from "./transport.ts";

export function runBilling<T>(operation: Operation<T>, options: RetryOptions): Promise<T> {
  const serviceOptions = options;
  return billing(operation, serviceOptions);
}
class CatalogRetryAdapter {
  invoke<T>(operation: Operation<T>, options: RetryOptions): Promise<T> {
    return catalog(operation, options);
  }
}
export function runCatalog<T>(operation: Operation<T>, options: RetryOptions): Promise<T> {
  const serviceOptions = options;
  return new CatalogRetryAdapter().invoke(operation, serviceOptions);
}
export function runNotifications<T>(operation: Operation<T>, options: RetryOptions): Promise<T> {
  const serviceOptions = options;
  return notifications(operation, serviceOptions);
}
