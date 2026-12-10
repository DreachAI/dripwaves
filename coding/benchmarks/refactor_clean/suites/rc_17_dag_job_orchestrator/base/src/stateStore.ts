import type { DagJob, JobOutcome } from "./types.ts";

export class JobStateStore<T> {
  private readonly jobs = new Map<string, DagJob>();
  private readonly dependents = new Map<string, string[]>();
  private readonly remainingDeps = new Map<string, number>();
  private readonly outcomes = new Map<string, JobOutcome<T>>();
  private readonly order: string[] = [];

  public constructor(jobs: readonly DagJob[]) {
    for (const job of jobs) {
      this.jobs.set(job.id, job);
      this.dependents.set(job.id, []);
    }
    for (const job of jobs) {
      const uniqueDeps = [...new Set(job.dependsOn ?? [])];
      this.remainingDeps.set(job.id, uniqueDeps.length);
      for (const dep of uniqueDeps) {
        this.dependents.get(dep)?.push(job.id);
      }
    }
  }

  public getJob(id: string): DagJob | undefined { return this.jobs.get(id); }
  public getDependents(id: string): readonly string[] { return this.dependents.get(id) ?? []; }
  public hasOutcome(id: string): boolean { return this.outcomes.has(id); }
  public setOutcome(id: string, outcome: JobOutcome<T>): void { this.outcomes.set(id, outcome); }
  public recordStart(id: string): void { this.order.push(id); }
  public getExecutionOrder(): readonly string[] { return [...this.order]; }
  public getAllIds(): readonly string[] { return [...this.jobs.keys()]; }

  public decrementDep(id: string): number {
    const next = (this.remainingDeps.get(id) ?? 0) - 1;
    this.remainingDeps.set(id, next);
    return next;
  }

  public getInitialReadyIds(): string[] {
    const ready: string[] = [];
    for (const [id, count] of this.remainingDeps.entries()) {
      if (count === 0) ready.push(id);
    }
    return ready;
  }

  public toRecord(): Readonly<Record<string, JobOutcome<T>>> {
    const out: Record<string, JobOutcome<T>> = {};
    for (const id of [...this.outcomes.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      const outcome = this.outcomes.get(id);
      if (outcome !== undefined) out[id] = outcome;
    }
    return out;
  }
}
