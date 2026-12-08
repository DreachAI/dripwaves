import type { DagJob, DagValidationResult } from "./index.ts";

export const cmpLex = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const cmpPriority = (byId: ReadonlyMap<string, DagJob>) => (a: string, b: string): number =>
  ((byId.get(b)?.priority ?? 0) - (byId.get(a)?.priority ?? 0)) || cmpLex(a, b);

export function validateDag(jobs: readonly DagJob[], expectedWorkspaceId?: string): DagValidationResult {
  const byId = new Map<string, DagJob>();
  for (const job of jobs) {
    if (!job.id.trim()) return { ok: false, code: "INVALID_JOB_ID", message: "Job id must be non-empty" };
    if (byId.has(job.id)) return { ok: false, code: "DUPLICATE_JOB_ID", message: `Duplicate job id: ${job.id}` };
    if (expectedWorkspaceId !== undefined && job.workspaceId !== expectedWorkspaceId) {
      return { ok: false, code: "WORKSPACE_MISMATCH", message: `Job ${job.id} belongs to workspace ${job.workspaceId}` };
    }
    byId.set(job.id, job);
  }
  const sorted = [...byId.keys()].sort(cmpLex);
  for (const id of sorted) {
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      if (!byId.has(dep)) return { ok: false, code: "MISSING_DEPENDENCY", message: `Job ${id} depends on unknown job ${dep}` };
    }
  }
  const color = new Map<string, number>();
  const path: string[] = [];
  const dfs = (id: string): readonly string[] | null => {
    color.set(id, 1);
    path.push(id);
    for (const dep of [...(byId.get(id)?.dependsOn ?? [])].sort(cmpLex)) {
      const c = color.get(dep) ?? 0;
      if (c === 1) return [...path.slice(path.indexOf(dep)), dep];
      if (c === 0) { const cyc = dfs(dep); if (cyc) return cyc; }
    }
    path.pop();
    color.set(id, 2);
    return null;
  };
  for (const id of sorted) {
    if ((color.get(id) ?? 0) === 0) {
      const cycle = dfs(id);
      if (cycle) return { ok: false, code: "CYCLE_DETECTED", message: `Cycle detected: ${cycle.join(" -> ")}`, cycle };
    }
  }
  return { ok: true };
}

export function buildGraph(jobs: readonly DagJob[]) {
  const byId = new Map<string, DagJob>();
  const dependents = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const job of jobs) { byId.set(job.id, job); dependents.set(job.id, []); }
  for (const job of jobs) {
    const deps = [...new Set(job.dependsOn ?? [])];
    inDegree.set(job.id, deps.length);
    for (const dep of deps) dependents.get(dep)?.push(job.id);
  }
  return { byId, dependents, inDegree };
}

export function topologicalLayers(jobs: readonly DagJob[]): readonly (readonly string[])[] {
  const check = validateDag(jobs);
  if (!check.ok) throw new Error(`${check.code ?? "INVALID_DAG"}: ${check.message ?? "Invalid DAG"}`);
  const { byId, dependents, inDegree } = buildGraph(jobs);
  const cmp = cmpPriority(byId);
  const layers: string[][] = [];
  let cur = [...inDegree.entries()].filter(([, d]) => d === 0).map(([id]) => id).sort(cmp);
  while (cur.length > 0) {
    layers.push(cur);
    const next: string[] = [];
    for (const id of cur) {
      for (const dep of dependents.get(id) ?? []) {
        const rem = (inDegree.get(dep) ?? 0) - 1;
        inDegree.set(dep, rem);
        if (rem === 0) next.push(dep);
      }
    }
    cur = next.sort(cmp);
  }
  return layers;
}
