export interface DagInput {
  readonly nodeCount: number;
  readonly edgesFrom: Int32Array;
  readonly edgesTo: Int32Array;
  readonly priorities: Int32Array;
}

export interface ScheduleResult {
  readonly ok: boolean;
  readonly order: Int32Array;
}

/**
 * Naive O(V^2 + E) priority topological scheduler:
 * builds JS adjacency arrays and linearly scans all V nodes at each step
 * to pick the highest-priority unvisited node with inDegree === 0.
 */
export function scheduleDag(input: DagInput): ScheduleResult {
  const { nodeCount, edgesFrom, edgesTo, priorities } = input;
  if (nodeCount === 0) {
    return { ok: true, order: new Int32Array(0) };
  }

  const adj: number[][] = Array.from({ length: nodeCount }, () => []);
  const inDegree: number[] = new Array<number>(nodeCount).fill(0);
  const visited: boolean[] = new Array<boolean>(nodeCount).fill(false);

  for (let e = 0; e < edgesFrom.length; e++) {
    const u = edgesFrom[e];
    const v = edgesTo[e];
    adj[u].push(v);
    inDegree[v]++;
  }

  const order = new Int32Array(nodeCount);
  for (let step = 0; step < nodeCount; step++) {
    let best = -1;
    let bestPri = -2147483648;
    for (let u = 0; u < nodeCount; u++) {
      if (!visited[u] && inDegree[u] === 0) {
        const pri = priorities[u];
        if (best === -1 || pri > bestPri) {
          best = u;
          bestPri = pri;
        }
      }
    }

    if (best === -1) {
      return { ok: false, order: new Int32Array(0) };
    }

    visited[best] = true;
    order[step] = best;
    const neighbors = adj[best];
    for (let i = 0; i < neighbors.length; i++) {
      inDegree[neighbors[i]]--;
    }
  }

  return { ok: true, order };
}
