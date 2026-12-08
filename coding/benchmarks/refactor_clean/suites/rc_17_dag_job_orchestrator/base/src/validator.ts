import type { DagJob, DagValidationResult } from "./types.ts";

export class DagGraphValidator {
  public validate(jobs: readonly DagJob[], expectedWorkspaceId?: string): DagValidationResult {
    const byId = new Map<string, DagJob>();
    for (const job of jobs) {
      if (job.id.trim().length === 0) {
        return { ok: false, code: "INVALID_JOB_ID", message: "Job id must be non-empty" };
      }
      if (byId.has(job.id)) {
        return { ok: false, code: "DUPLICATE_JOB_ID", message: `Duplicate job id: ${job.id}` };
      }
      if (expectedWorkspaceId !== undefined && job.workspaceId !== expectedWorkspaceId) {
        return { ok: false, code: "WORKSPACE_MISMATCH", message: `Job ${job.id} belongs to workspace ${job.workspaceId}` };
      }
      byId.set(job.id, job);
    }

    const sortedIds = [...byId.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const id of sortedIds) {
      const job = byId.get(id);
      if (job === undefined) continue;
      for (const dep of job.dependsOn ?? []) {
        if (!byId.has(dep)) {
          return { ok: false, code: "MISSING_DEPENDENCY", message: `Job ${id} depends on unknown job ${dep}` };
        }
      }
    }

    const state = new Map<string, number>();
    const path: string[] = [];
    const dfs = (id: string): readonly string[] | null => {
      state.set(id, 1);
      path.push(id);
      const job = byId.get(id);
      const deps = [...(job?.dependsOn ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      for (const dep of deps) {
        const st = state.get(dep) ?? 0;
        if (st === 1) {
          const idx = path.indexOf(dep);
          return [...path.slice(idx), dep];
        }
        if (st === 0) {
          const found = dfs(dep);
          if (found !== null) return found;
        }
      }
      path.pop();
      state.set(id, 2);
      return null;
    };

    for (const id of sortedIds) {
      if ((state.get(id) ?? 0) === 0) {
        const cycle = dfs(id);
        if (cycle !== null) {
          return { ok: false, code: "CYCLE_DETECTED", message: `Cycle detected: ${cycle.join(" -> ")}`, cycle };
        }
      }
    }
    return { ok: true };
  }
}
