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
 * O((V + E) log V) Kahn's priority DAG scheduler using:
 * - Compressed Sparse Row (CSR) typed-array adjacency (zero JS object/array allocs per node)
 * - Int32Array in-degrees
 * - Int32Array binary max-heap ordered by (priority DESC, nodeId ASC)
 */
export function scheduleDag(input: DagInput): ScheduleResult {
  const { nodeCount, edgesFrom, edgesTo, priorities } = input;
  if (nodeCount === 0) {
    return { ok: true, order: new Int32Array(0) };
  }

  const edgeCount = edgesFrom.length;
  const outDeg = new Int32Array(nodeCount);
  const inDeg = new Int32Array(nodeCount);

  for (let e = 0; e < edgeCount; e++) {
    outDeg[edgesFrom[e]]++;
    inDeg[edgesTo[e]]++;
  }

  // Prefix sums for CSR offsets
  const offsets = new Int32Array(nodeCount + 1);
  let acc = 0;
  for (let u = 0; u < nodeCount; u++) {
    offsets[u] = acc;
    acc += outDeg[u];
  }
  offsets[nodeCount] = acc;

  const cursor = new Int32Array(nodeCount);
  cursor.set(offsets.subarray(0, nodeCount));
  const targets = new Int32Array(edgeCount);
  for (let e = 0; e < edgeCount; e++) {
    const u = edgesFrom[e];
    targets[cursor[u]++] = edgesTo[e];
  }

  // Binary max-heap storing node IDs ordered by (priorities[u] DESC, u ASC)
  const heap = new Int32Array(nodeCount);
  let heapSize = 0;

  const pushHeap = (node: number): void => {
    let i = heapSize++;
    const pri = priorities[node];
    while (i > 0) {
      const parent = (i - 1) >>> 1;
      const pNode = heap[parent];
      const pPri = priorities[pNode];
      if (pPri > pri || (pPri === pri && pNode < node)) break;
      heap[i] = pNode;
      i = parent;
    }
    heap[i] = node;
  };

  for (let u = 0; u < nodeCount; u++) {
    if (inDeg[u] === 0) {
      pushHeap(u);
    }
  }

  const order = new Int32Array(nodeCount);
  let scheduled = 0;

  while (heapSize > 0) {
    // Pop max-priority node
    const u = heap[0];
    heapSize--;
    if (heapSize > 0) {
      const moved = heap[heapSize];
      const movedPri = priorities[moved];
      let i = 0;
      const half = heapSize >>> 1;
      while (i < half) {
        let best = (i << 1) + 1;
        const right = best + 1;
        let bestNode = heap[best];
        let bestPri = priorities[bestNode];
        if (right < heapSize) {
          const rNode = heap[right];
          const rPri = priorities[rNode];
          if (rPri > bestPri || (rPri === bestPri && rNode < bestNode)) {
            best = right;
            bestNode = rNode;
            bestPri = rPri;
          }
        }
        if (movedPri > bestPri || (movedPri === bestPri && moved < bestNode)) break;
        heap[i] = bestNode;
        i = best;
      }
      heap[i] = moved;
    }

    order[scheduled++] = u;

    const start = offsets[u];
    const end = offsets[u + 1];
    for (let e = start; e < end; e++) {
      const v = targets[e];
      if (--inDeg[v] === 0) {
        pushHeap(v);
      }
    }
  }

  if (scheduled !== nodeCount) {
    return { ok: false, order: new Int32Array(0) };
  }

  return { ok: true, order };
}
