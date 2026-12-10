import { JobStateStore } from "./stateStore.ts";
import type { DagJob, DagRunOptions, DagRunResult, DagValidationErrorCode, DagValidationResult, JobOutcome, JobStatus } from "./types.ts";
import { DagGraphValidator } from "./validator.ts";
import { ConcurrentWorkerPool } from "./workerPool.ts";

export type { DagJob, DagRunOptions, DagRunResult, DagValidationErrorCode, DagValidationResult, JobOutcome, JobStatus };

class DagOrchestrator {
  private readonly validator = new DagGraphValidator();
  public validate(jobs: readonly DagJob[], expectedWorkspaceId?: string): DagValidationResult { return this.validator.validate(jobs, expectedWorkspaceId); }

  public computeLayers(jobs: readonly DagJob[]): readonly (readonly string[])[] {
    const check = this.validator.validate(jobs);
    if (!check.ok) throw new Error(`${check.code ?? "INVALID_DAG"}: ${check.message ?? "Invalid DAG"}`);
    const byId = new Map<string, DagJob>();
    const inDegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();
    for (const job of jobs) { byId.set(job.id, job); dependents.set(job.id, []); }
    for (const job of jobs) {
      const uniqueDeps = [...new Set(job.dependsOn ?? [])];
      inDegree.set(job.id, uniqueDeps.length);
      for (const dep of uniqueDeps) dependents.get(dep)?.push(job.id);
    }
    const cmp = (a: string, b: string): number => {
      const diff = (byId.get(b)?.priority ?? 0) - (byId.get(a)?.priority ?? 0);
      return diff !== 0 ? diff : a < b ? -1 : a > b ? 1 : 0;
    };
    const layers: string[][] = [];
    let current = [...inDegree.entries()].filter(([, d]) => d === 0).map(([id]) => id).sort(cmp);
    while (current.length > 0) {
      layers.push(current);
      const next: string[] = [];
      for (const id of current) {
        for (const depId of dependents.get(id) ?? []) {
          const rem = (inDegree.get(depId) ?? 0) - 1;
          inDegree.set(depId, rem);
          if (rem === 0) next.push(depId);
        }
      }
      current = next.sort(cmp);
    }
    return layers;
  }

  public async run<T>(jobs: readonly DagJob[], executor: (job: DagJob, attempt: number) => Promise<T> | T, options?: DagRunOptions): Promise<DagRunResult<T>> {
    const check = this.validator.validate(jobs, options?.workspaceId);
    if (!check.ok) throw new Error(`${check.code ?? "INVALID_DAG"}: ${check.message ?? "Invalid DAG"}`);
    return new ConcurrentWorkerPool<T>(new JobStateStore<T>(jobs), options).executeAll(executor);
  }
}

const DEFAULT_ORCHESTRATOR = new DagOrchestrator();
export function validateDag(jobs: readonly DagJob[], expectedWorkspaceId?: string): DagValidationResult { return DEFAULT_ORCHESTRATOR.validate(jobs, expectedWorkspaceId); }
export function topologicalLayers(jobs: readonly DagJob[]): readonly (readonly string[])[] { return DEFAULT_ORCHESTRATOR.computeLayers(jobs); }
export async function runDag<T>(jobs: readonly DagJob[], executor: (job: DagJob, attempt: number) => Promise<T> | T, options?: DagRunOptions): Promise<DagRunResult<T>> {
  return DEFAULT_ORCHESTRATOR.run(jobs, executor, options);
}
