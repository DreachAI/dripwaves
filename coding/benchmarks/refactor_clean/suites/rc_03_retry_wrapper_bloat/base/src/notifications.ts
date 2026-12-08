import { guard } from "./transport.ts";
import type { Operation, RetryOptions } from "./transport.ts";

export async function runNotifications<T>(operation: Operation<T>, options: RetryOptions): Promise<T> {
  const signal = options.signal;
  let attempt = 1;
  for (;;) {
    signal?.throwIfAborted();
    const outcome = await guard(signal, () => operation(attempt, signal)).then(
      value => ({ ok: true, value } as const),
      (error: unknown) => ({ ok: false, error } as const),
    );
    signal?.throwIfAborted();
    if (outcome.ok) {
      return outcome.value;
    }
    if (attempt === 4) {
      throw outcome.error;
    }
    if (!options.shouldRetry(outcome.error)) {
      throw outcome.error;
    }
    signal?.throwIfAborted();
    const exponential = 10 * 2 ** (attempt - 1);
    const ceiling = Math.min(25, exponential);
    const sample = options.random();
    let jitter = Math.floor(ceiling * Math.max(0, Math.min(1, sample)) / 2);
    if (!Number.isFinite(jitter)) {
      jitter = 0;
    }
    const milliseconds = ceiling + jitter;
    await guard(signal, () => options.wait(milliseconds, signal));
    attempt += 1;
  }
}
