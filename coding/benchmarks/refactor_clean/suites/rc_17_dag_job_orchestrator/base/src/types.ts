export interface DagJob {
  readonly id: string; readonly workspaceId: string; readonly dependsOn?: readonly string[];
  readonly priority?: number; readonly maxAttempts?: number; readonly baseDelayMs?: number;
}
export type DagValidationErrorCode = "INVALID_JOB_ID" | "DUPLICATE_JOB_ID" | "MISSING_DEPENDENCY" | "CYCLE_DETECTED" | "WORKSPACE_MISMATCH";
export interface DagValidationResult { readonly ok: boolean; readonly code?: DagValidationErrorCode; readonly message?: string; readonly cycle?: readonly string[] }
export type JobStatus = "succeeded" | "failed" | "skipped" | "cancelled";
export interface JobOutcome<T = unknown> {
  readonly id: string; readonly status: JobStatus; readonly attempts: number;
  readonly value?: T; readonly error?: unknown; readonly skippedBy?: readonly string[];
}
export interface DagRunOptions {
  readonly workspaceId?: string; readonly maxConcurrency?: number; readonly failFast?: boolean;
  readonly signal?: AbortSignal; readonly retryIf?: (error: unknown, attempt: number, job: DagJob) => boolean; readonly sleep?: (ms: number) => Promise<void>;
}
export interface DagRunResult<T = unknown> {
  readonly status: "succeeded" | "failed" | "cancelled"; readonly outcomes: Readonly<Record<string, JobOutcome<T>>>; readonly executionOrder: readonly string[];
}
