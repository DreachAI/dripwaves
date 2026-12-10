export type Operation<T> = (attempt: number, signal?: AbortSignal) => T | Promise<T>;
export type RetryOptions = {
  wait: (ms: number, signal?: AbortSignal) => void | Promise<void>;
  random: () => number;
  shouldRetry: (error: unknown) => boolean;
  signal?: AbortSignal;
};
export function guard<T>(signal: AbortSignal | undefined, work: () => T | Promise<T>): Promise<T> {
  if (signal === undefined) {
    return Promise.resolve().then(work);
  }
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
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
