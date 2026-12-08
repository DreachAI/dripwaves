import { buildGraph, cmpLex, cmpPriority, topologicalLayers, validateDag } from "./graph.ts";

export { topologicalLayers, validateDag };
export interface DagJob { readonly id: string; readonly workspaceId: string; readonly dependsOn?: readonly string[]; readonly priority?: number; readonly maxAttempts?: number; readonly baseDelayMs?: number }
export type DagValidationErrorCode = "INVALID_JOB_ID" | "DUPLICATE_JOB_ID" | "MISSING_DEPENDENCY" | "CYCLE_DETECTED" | "WORKSPACE_MISMATCH";
export interface DagValidationResult { readonly ok: boolean; readonly code?: DagValidationErrorCode; readonly message?: string; readonly cycle?: readonly string[] }
export type JobStatus = "succeeded" | "failed" | "skipped" | "cancelled";
export interface JobOutcome<T = unknown> { readonly id: string; readonly status: JobStatus; readonly attempts: number; readonly value?: T; readonly error?: unknown; readonly skippedBy?: readonly string[] }
export interface DagRunOptions {
  readonly workspaceId?: string; readonly maxConcurrency?: number; readonly failFast?: boolean;
  readonly signal?: AbortSignal; readonly retryIf?: (error: unknown, attempt: number, job: DagJob) => boolean; readonly sleep?: (ms: number) => Promise<void>;
}
export interface DagRunResult<T = unknown> { readonly status: "succeeded" | "failed" | "cancelled"; readonly outcomes: Readonly<Record<string, JobOutcome<T>>>; readonly executionOrder: readonly string[] }

async function runJob<T>(job: DagJob, executor: (job: DagJob, attempt: number) => Promise<T> | T, options?: DagRunOptions) {
  const maxAttempts = job.maxAttempts ?? 1;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new RangeError(`Invalid maxAttempts for job ${job.id}`);
  for (let attempts = 1; ; attempts += 1) {
    const res = await Promise.resolve().then(() => executor(job, attempts)).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    if (res.ok) return { ok: true as const, value: res.value, attempts };
    const retry = attempts < maxAttempts && (options?.retryIf ? options.retryIf(res.error, attempts, job) : true);
    if (!retry || options?.signal?.aborted) return { ok: false as const, error: res.error, attempts };
    const base = job.baseDelayMs ?? 0;
    if (base > 0 && options?.sleep) await options.sleep(base * 2 ** (attempts - 1));
  }
}

export async function runDag<T>(jobs: readonly DagJob[], executor: (job: DagJob, attempt: number) => Promise<T> | T, options?: DagRunOptions): Promise<DagRunResult<T>> {
  const check = validateDag(jobs, options?.workspaceId);
  if (!check.ok) throw new Error(`${check.code ?? "INVALID_DAG"}: ${check.message ?? "Invalid DAG"}`);
  const limit = options?.maxConcurrency ?? Number.POSITIVE_INFINITY;
  if (limit !== Number.POSITIVE_INFINITY && (!Number.isSafeInteger(limit) || limit < 1)) throw new RangeError("maxConcurrency must be a positive integer or Infinity");

  const { byId, dependents, inDegree } = buildGraph(jobs);
  const cmp = cmpPriority(byId);
  const queue = [...inDegree.entries()].filter(([, d]) => d === 0).map(([id]) => id);
  const outcomes = new Map<string, JobOutcome<T>>();
  const blockers = new Map<string, Set<string>>();
  const running = new Set<Promise<void>>();
  const executionOrder: string[] = [];
  let anyFailed = false;
  let anyCancelled = false;

  const markSkipped = (failedId: string): void => {
    const stack = [...(dependents.get(failedId) ?? [])];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const cur = stack.pop();
      if (!cur || seen.has(cur)) continue;
      seen.add(cur);
      const set = blockers.get(cur) ?? new Set<string>();
      set.add(failedId);
      blockers.set(cur, set);
      stack.push(...(dependents.get(cur) ?? []));
    }
  };

  const launch = (): void => {
    queue.sort(cmp);
    while (running.size < limit && queue.length > 0 && !options?.signal?.aborted && !(options?.failFast && anyFailed)) {
      const id = queue.shift();
      const job = id ? byId.get(id) : undefined;
      if (!id || !job || outcomes.has(id) || blockers.has(id)) continue;
      executionOrder.push(id);
      const tracked = runJob(job, executor, options).then((res) => {
        if (res.ok) {
          outcomes.set(id, { id, status: "succeeded", attempts: res.attempts, value: res.value });
          for (const dep of dependents.get(id) ?? []) {
            const rem = (inDegree.get(dep) ?? 0) - 1;
            inDegree.set(dep, rem);
            if (rem === 0 && !blockers.has(dep)) queue.push(dep);
          }
        } else {
          anyFailed = true;
          outcomes.set(id, { id, status: "failed", attempts: res.attempts, error: res.error });
          markSkipped(id);
        }
      }).finally(() => { running.delete(tracked); });
      running.add(tracked);
    }
  };

  launch();
  while (running.size > 0) { await Promise.race(running); launch(); }

  const outRecord: Record<string, JobOutcome<T>> = {};
  for (const id of [...byId.keys()].sort(cmpLex)) {
    const existing = outcomes.get(id);
    if (existing) { outRecord[id] = existing; continue; }
    const blocked = blockers.get(id);
    if (blocked?.size) outRecord[id] = { id, status: "skipped", attempts: 0, skippedBy: [...blocked].sort(cmpLex) };
    else { anyCancelled = true; outRecord[id] = { id, status: "cancelled", attempts: 0 }; }
  }
  return { status: anyFailed ? "failed" : anyCancelled ? "cancelled" : "succeeded", outcomes: outRecord, executionOrder };
}
