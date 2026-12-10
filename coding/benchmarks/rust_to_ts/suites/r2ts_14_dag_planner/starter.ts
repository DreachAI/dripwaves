export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export interface TaskSpec {
  readonly id: string;
  readonly duration: bigint;
  readonly deps: readonly string[];
}

export interface TaskSchedule {
  readonly earliestStart: bigint;
  readonly earliestFinish: bigint;
  readonly latestStart: bigint;
  readonly latestFinish: bigint;
  readonly slack: bigint;
  readonly isCritical: boolean;
}

export interface DagPlan {
  readonly topoOrder: readonly string[];
  readonly layers: readonly (readonly string[])[];
  readonly schedules: ReadonlyMap<string, TaskSchedule>;
  readonly totalDuration: bigint;
  readonly criticalPath: readonly string[];
}

export type DagError =
  | { readonly kind: "EmptyTaskId" }
  | { readonly kind: "DuplicateTask"; readonly id: string }
  | { readonly kind: "MissingDependency"; readonly taskId: string; readonly depId: string }
  | { readonly kind: "NegativeDuration"; readonly id: string }
  | { readonly kind: "DurationOverflow" }
  | { readonly kind: "CycleDetected"; readonly cycle: readonly string[] };

export function planDag(tasks: readonly TaskSpec[]): Result<DagPlan, DagError> {
  void tasks;
  throw new Error("not implemented");
}
