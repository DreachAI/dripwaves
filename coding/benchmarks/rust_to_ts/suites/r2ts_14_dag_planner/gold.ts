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

const U64_MAX = 18446744073709551615n;

function cmpUtf8(a: string, b: string): number {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  const len = Math.min(ea.length, eb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (ea[i] ?? 0) - (eb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return ea.length - eb.length;
}

function canonicalizeCycle(cycle: readonly string[]): string[] {
  if (cycle.length === 0) return [];
  let minIdx = 0;
  for (let i = 1; i < cycle.length; i += 1) {
    const cur = cycle[i];
    const best = cycle[minIdx];
    if (cur !== undefined && best !== undefined && cmpUtf8(cur, best) < 0) {
      minIdx = i;
    }
  }
  const rotated = [...cycle.slice(minIdx), ...cycle.slice(0, minIdx)];
  const first = rotated[0];
  if (first !== undefined) rotated.push(first);
  return rotated;
}

function findCycle(
  nodes: readonly string[],
  adj: ReadonlyMap<string, readonly string[]>,
): string[] | null {
  const color = new Map<string, number>();
  const stack: string[] = [];

  function dfs(u: string): string[] | null {
    color.set(u, 1);
    stack.push(u);
    const neighbors = adj.get(u) ?? [];
    for (const v of neighbors) {
      const c = color.get(v) ?? 0;
      if (c === 1) {
        const idx = stack.indexOf(v);
        return canonicalizeCycle(stack.slice(idx));
      }
      if (c === 0) {
        const found = dfs(v);
        if (found !== null) return found;
      }
    }
    stack.pop();
    color.set(u, 2);
    return null;
  }

  for (const node of nodes) {
    if ((color.get(node) ?? 0) === 0) {
      const cycle = dfs(node);
      if (cycle !== null) return cycle;
    }
  }
  return null;
}

function heapPush(heap: string[], val: string): void {
  heap.push(val);
  let i = heap.length - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    const pVal = heap[parent];
    const iVal = heap[i];
    if (pVal !== undefined && iVal !== undefined && cmpUtf8(iVal, pVal) < 0) {
      heap[parent] = iVal;
      heap[i] = pVal;
      i = parent;
    } else {
      break;
    }
  }
}

function heapPop(heap: string[]): string | undefined {
  if (heap.length === 0) return undefined;
  const top = heap[0];
  const last = heap.pop();
  if (heap.length > 0 && last !== undefined) {
    heap[0] = last;
    let i = 0;
    for (;;) {
      const left = 2 * i + 1;
      const right = 2 * i + 2;
      let smallest = i;
      const lVal = heap[left];
      const sVal = heap[smallest];
      if (lVal !== undefined && sVal !== undefined && cmpUtf8(lVal, sVal) < 0) {
        smallest = left;
      }
      const rVal = heap[right];
      const s2Val = heap[smallest];
      if (rVal !== undefined && s2Val !== undefined && cmpUtf8(rVal, s2Val) < 0) {
        smallest = right;
      }
      if (smallest !== i) {
        const tmp = heap[i];
        const next = heap[smallest];
        if (tmp !== undefined && next !== undefined) {
          heap[i] = next;
          heap[smallest] = tmp;
        }
        i = smallest;
      } else {
        break;
      }
    }
  }
  return top;
}

export function planDag(tasks: readonly TaskSpec[]): Result<DagPlan, DagError> {
  const durations = new Map<string, bigint>();
  const depsMap = new Map<string, string[]>();

  for (const t of tasks) {
    if (t.id.length === 0) {
      return { ok: false, error: { kind: "EmptyTaskId" } };
    }
    if (t.duration < 0n) {
      return { ok: false, error: { kind: "NegativeDuration", id: t.id } };
    }
    if (t.duration > U64_MAX) {
      return { ok: false, error: { kind: "DurationOverflow" } };
    }
    if (durations.has(t.id)) {
      return { ok: false, error: { kind: "DuplicateTask", id: t.id } };
    }
    durations.set(t.id, t.duration);
    const dedup = Array.from(new Set(t.deps)).sort(cmpUtf8);
    depsMap.set(t.id, dedup);
  }

  const nodes = Array.from(durations.keys()).sort(cmpUtf8);
  const adj = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const id of nodes) {
    adj.set(id, []);
    inDegree.set(id, 0);
  }

  for (const taskId of nodes) {
    const deps = depsMap.get(taskId) ?? [];
    for (const depId of deps) {
      if (!durations.has(depId)) {
        return { ok: false, error: { kind: "MissingDependency", taskId, depId } };
      }
      adj.get(depId)?.push(taskId);
      inDegree.set(taskId, (inDegree.get(taskId) ?? 0) + 1);
    }
  }
  for (const list of adj.values()) {
    list.sort(cmpUtf8);
  }

  const cycle = findCycle(nodes, adj);
  if (cycle !== null) {
    return { ok: false, error: { kind: "CycleDetected", cycle } };
  }

  if (nodes.length === 0) {
    return {
      ok: true,
      value: {
        topoOrder: [],
        layers: [],
        schedules: new Map(),
        totalDuration: 0n,
        criticalPath: [],
      },
    };
  }

  const heap: string[] = [];
  for (const id of nodes) {
    if ((inDegree.get(id) ?? 0) === 0) {
      heapPush(heap, id);
    }
  }

  const topoOrder: string[] = [];
  const remDeg = new Map(inDegree);
  for (;;) {
    const u = heapPop(heap);
    if (u === undefined) break;
    topoOrder.push(u);
    for (const v of adj.get(u) ?? []) {
      const nextDeg = (remDeg.get(v) ?? 0) - 1;
      remDeg.set(v, nextDeg);
      if (nextDeg === 0) {
        heapPush(heap, v);
      }
    }
  }

  const layerOf = new Map<string, number>();
  let maxLayer = 0;
  for (const u of topoOrder) {
    let l = 0;
    for (const dep of depsMap.get(u) ?? []) {
      const depL = (layerOf.get(dep) ?? 0) + 1;
      if (depL > l) l = depL;
    }
    layerOf.set(u, l);
    if (l > maxLayer) maxLayer = l;
  }

  const layers: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const id of nodes) {
    const l = layerOf.get(id) ?? 0;
    layers[l]?.push(id);
  }

  const es = new Map<string, bigint>();
  const ef = new Map<string, bigint>();
  let totalDuration = 0n;
  for (const u of topoOrder) {
    let start = 0n;
    for (const dep of depsMap.get(u) ?? []) {
      const depFinish = ef.get(dep) ?? 0n;
      if (depFinish > start) start = depFinish;
    }
    const finish = start + (durations.get(u) ?? 0n);
    if (finish > U64_MAX) {
      return { ok: false, error: { kind: "DurationOverflow" } };
    }
    es.set(u, start);
    ef.set(u, finish);
    if (finish > totalDuration) totalDuration = finish;
  }

  const ls = new Map<string, bigint>();
  const lf = new Map<string, bigint>();
  for (let i = topoOrder.length - 1; i >= 0; i -= 1) {
    const u = topoOrder[i];
    if (u === undefined) continue;
    const succs = adj.get(u) ?? [];
    let latestFinish = totalDuration;
    if (succs.length > 0) {
      let minSuccStart: bigint | null = null;
      for (const v of succs) {
        const vs = ls.get(v) ?? totalDuration;
        if (minSuccStart === null || vs < minSuccStart) {
          minSuccStart = vs;
        }
      }
      latestFinish = minSuccStart ?? totalDuration;
    }
    const latestStart = latestFinish - (durations.get(u) ?? 0n);
    lf.set(u, latestFinish);
    ls.set(u, latestStart);
  }

  const schedules = new Map<string, TaskSchedule>();
  for (const id of nodes) {
    const earliestStart = es.get(id) ?? 0n;
    const earliestFinish = ef.get(id) ?? 0n;
    const latestStart = ls.get(id) ?? 0n;
    const latestFinish = lf.get(id) ?? 0n;
    const slack = latestStart - earliestStart;
    schedules.set(id, {
      earliestStart,
      earliestFinish,
      latestStart,
      latestFinish,
      slack,
      isCritical: slack === 0n,
    });
  }

  const hasTightIn = new Set<string>();
  for (const u of nodes) {
    if (schedules.get(u)?.isCritical !== true) continue;
    for (const v of adj.get(u) ?? []) {
      if (schedules.get(v)?.isCritical === true && ef.get(u) === es.get(v)) {
        hasTightIn.add(v);
      }
    }
  }

  const criticalPath: string[] = [];
  let cur: string | undefined = nodes.find(
    (id) =>
      schedules.get(id)?.isCritical === true &&
      es.get(id) === 0n &&
      !hasTightIn.has(id),
  );
  while (cur !== undefined) {
    criticalPath.push(cur);
    const curFinish = ef.get(cur);
    const next = (adj.get(cur) ?? []).find(
      (v) => schedules.get(v)?.isCritical === true && curFinish === es.get(v),
    );
    cur = next;
  }

  return {
    ok: true,
    value: {
      topoOrder,
      layers,
      schedules,
      totalDuration,
      criticalPath,
    },
  };
}
