export type Operation<T> = (attempt: number, signal?: AbortSignal) => T | Promise<T>;
export type RetryOptions = {
  wait: (ms: number, signal?: AbortSignal) => void | Promise<void>;
  random: () => number;
  shouldRetry: (error: unknown) => boolean;
  signal?: AbortSignal;
};
type Policy = { attempts: number; initial: number; cap: number };
const policies = {
  billing: { attempts: 2, initial: 100, cap: 150 },
  catalog: { attempts: 3, initial: 20, cap: 30 },
  notifications: { attempts: 4, initial: 10, cap: 25 },
} satisfies Record<string, Policy>;

function abortable<T>(signal: AbortSignal | undefined, work: () => T | Promise<T>): Promise<T> {
  if (!signal) return Promise.resolve().then(work);
  return new Promise<T>((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    void Promise.resolve().then(() => {
      signal.throwIfAborted();
      return work();
    }).then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", cancel);
    });
  });
}

function backoff(policy: Policy, attempt: number, sample: number): number {
  const delay = Math.min(policy.cap, policy.initial * 2 ** (attempt - 1));
  const fraction = Number.isNaN(sample) ? 0 : Math.max(0, Math.min(1, sample));
  return delay + Math.floor(delay * fraction / 2);
}
function retryWith(policy: Policy) {
  return async function <T>(operation: Operation<T>, options: RetryOptions): Promise<T> {
    const signal = options.signal;
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted();
      const outcome = await abortable(signal, () => operation(attempt, signal)).then(
        value => ({ ok: true, value } as const),
        (error: unknown) => ({ ok: false, error } as const),
      );
      signal?.throwIfAborted();
      if (outcome.ok) return outcome.value;
      if (attempt === policy.attempts || !options.shouldRetry(outcome.error)) throw outcome.error;
      signal?.throwIfAborted();
      const delay = backoff(policy, attempt, options.random());
      await abortable(signal, () => options.wait(delay, signal));
    }
  };
}

export const runBilling = retryWith(policies.billing);
export const runCatalog = retryWith(policies.catalog);
export const runNotifications = retryWith(policies.notifications);
