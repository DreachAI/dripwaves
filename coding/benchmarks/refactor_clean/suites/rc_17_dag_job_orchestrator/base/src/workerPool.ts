import { ExponentialRetryPolicy } from "./retryPolicy.ts";
import { JobStateStore } from "./stateStore.ts";
import type { DagJob, DagRunOptions, DagRunResult } from "./types.ts";

export class ConcurrentWorkerPool<T> {
  private readonly store: JobStateStore<T>;
  private readonly retryPolicy: ExponentialRetryPolicy;
  private readonly maxConcurrency: number;
  private readonly failFast: boolean;
  private readonly signal: AbortSignal | undefined;

  public constructor(store: JobStateStore<T>, options?: DagRunOptions) {
    this.store = store;
    this.retryPolicy = new ExponentialRetryPolicy(options);
    const mc = options?.maxConcurrency ?? Number.POSITIVE_INFINITY;
    if (mc !== Number.POSITIVE_INFINITY && (!Number.isSafeInteger(mc) || mc < 1)) throw new RangeError("maxConcurrency must be a positive integer or Infinity");
    this.maxConcurrency = mc;
    this.failFast = options?.failFast ?? false;
    this.signal = options?.signal;
  }

  private sortQueue(queue: string[]): void {
    queue.sort((a, b) => {
      const diff = (this.store.getJob(b)?.priority ?? 0) - (this.store.getJob(a)?.priority ?? 0);
      return diff !== 0 ? diff : a < b ? -1 : a > b ? 1 : 0;
    });
  }

  private propagateSkip(failedId: string, blockers: Map<string, Set<string>>): void {
    const stack = [...this.store.getDependents(failedId)];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const cur = stack.pop();
      if (cur === undefined || visited.has(cur)) continue;
      visited.add(cur);
      const set = blockers.get(cur) ?? new Set<string>();
      set.add(failedId);
      blockers.set(cur, set);
      for (const next of this.store.getDependents(cur)) stack.push(next);
    }
  }

  private async runWithRetries(job: DagJob, executor: (job: DagJob, attempt: number) => Promise<T> | T) {
    let attempt = 0;
    while (true) {
      attempt += 1;
      const res = await Promise.resolve().then(() => executor(job, attempt)).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      if (res.ok) return { ok: true as const, value: res.value, attempts: attempt };
      if (!this.retryPolicy.shouldRetry(res.error, attempt, job) || this.signal?.aborted) return { ok: false as const, error: res.error, attempts: attempt };
      await this.retryPolicy.waitBeforeRetry(attempt, job);
    }
  }

  public async executeAll(executor: (job: DagJob, attempt: number) => Promise<T> | T): Promise<DagRunResult<T>> {
    const queue = this.store.getInitialReadyIds();
    const blockers = new Map<string, Set<string>>();
    const running = new Set<Promise<void>>();
    let anyFailed = false;
    let anyCancelled = false;

    const launch = (): void => {
      this.sortQueue(queue);
      while (running.size < this.maxConcurrency && queue.length > 0 && !this.signal?.aborted && !(this.failFast && anyFailed)) {
        const id = queue.shift();
        if (id === undefined || this.store.hasOutcome(id) || blockers.has(id)) continue;
        const job = this.store.getJob(id);
        if (job === undefined) continue;
        this.store.recordStart(id);
        const task = this.runWithRetries(job, executor).then((res) => {
          if (res.ok) {
            this.store.setOutcome(id, { id, status: "succeeded", attempts: res.attempts, value: res.value });
            for (const depId of this.store.getDependents(id)) {
              if (this.store.decrementDep(depId) === 0 && !blockers.has(depId)) queue.push(depId);
            }
          } else {
            anyFailed = true;
            this.store.setOutcome(id, { id, status: "failed", attempts: res.attempts, error: res.error });
            this.propagateSkip(id, blockers);
          }
        });
        const tracked = task.finally(() => { running.delete(tracked); });
        running.add(tracked);
      }
    };

    launch();
    while (running.size > 0) { await Promise.race(running); launch(); }
    for (const id of this.store.getAllIds()) {
      if (this.store.hasOutcome(id)) continue;
      const blockedBy = blockers.get(id);
      if (blockedBy !== undefined && blockedBy.size > 0) {
        this.store.setOutcome(id, { id, status: "skipped", attempts: 0, skippedBy: [...blockedBy].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) });
      } else {
        anyCancelled = true;
        this.store.setOutcome(id, { id, status: "cancelled", attempts: 0 });
      }
    }
    return { status: anyFailed ? "failed" : anyCancelled ? "cancelled" : "succeeded", outcomes: this.store.toRecord(), executionOrder: this.store.getExecutionOrder() };
  }
}
