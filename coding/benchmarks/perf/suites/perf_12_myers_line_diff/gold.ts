export type DiffOpKind = "equal" | "delete" | "insert";

export interface DiffOp {
  readonly op: DiffOpKind;
  readonly line: string;
}

/**
 * Myers O((N+M)D) shortest edit script diff with:
 * - O(min(N,M)) common prefix & suffix trimming
 * - Line-to-int32 interning for fast integer equality checks
 * - Compact typed-array frontier trace + exact backtrack
 */
export function diffLines(a: readonly string[], b: readonly string[]): DiffOp[] {
  const nTotal = a.length;
  const mTotal = b.length;

  // 1. Common prefix trimming
  let prefix = 0;
  const minLen = nTotal < mTotal ? nTotal : mTotal;
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix++;
  }

  // 2. Common suffix trimming
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[nTotal - 1 - suffix] === b[mTotal - 1 - suffix]
  ) {
    suffix++;
  }

  const n = nTotal - prefix - suffix;
  const m = mTotal - prefix - suffix;

  if (n === 0 || m === 0) {
    const out = new Array<DiffOp>(prefix + n + m + suffix);
    let idx = 0;
    for (let i = 0; i < prefix; i++) out[idx++] = { op: "equal", line: a[i] };
    for (let i = 0; i < n; i++) out[idx++] = { op: "delete", line: a[prefix + i] };
    for (let j = 0; j < m; j++) out[idx++] = { op: "insert", line: b[prefix + j] };
    for (let i = nTotal - suffix; i < nTotal; i++) out[idx++] = { op: "equal", line: a[i] };
    return out;
  }

  // 3. Intern middle lines to Int32Array IDs
  const intern = new Map<string, number>();
  let nextId = 1;
  const aIds = new Int32Array(n);
  const bIds = new Int32Array(m);

  for (let i = 0; i < n; i++) {
    const s = a[prefix + i];
    let id = intern.get(s);
    if (id === undefined) {
      id = nextId++;
      intern.set(s, id);
    }
    aIds[i] = id;
  }
  for (let j = 0; j < m; j++) {
    const s = b[prefix + j];
    let id = intern.get(s);
    if (id === undefined) {
      id = nextId++;
      intern.set(s, id);
    }
    bIds[j] = id;
  }

  // 4. Myers forward search storing compact V slices for each d
  const maxD = n + m;
  const vOffset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  // Store only active slice [-d..d] for each d (size 2*d + 1) -> O(D^2) memory, tiny for realistic diffs!
  const trace: Int32Array[] = [];

  let foundD = -1;
  for (let d = 0; d <= maxD; d++) {
    const snap = new Int32Array(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[vOffset + k - 1] < v[vOffset + k + 1])) {
        x = v[vOffset + k + 1]; // insertion (move down)
      } else {
        x = v[vOffset + k - 1] + 1; // deletion (move right)
      }
      let y = x - k;
      while (x < n && y < m && aIds[x] === bIds[y]) {
        x++;
        y++;
      }
      v[vOffset + k] = x;
      snap[k + d] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    trace.push(snap);
    if (foundD !== -1) break;
  }

  // 5. Backtrack from (n, m) down to (0, 0) recording ops in reverse
  // Encode op as (kind << 0): 0 = equal, 1 = delete, 2 = insert, plus index in a or b
  const revKinds: number[] = [];
  const revIdx: number[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d--) {
    const prev = trace[d - 1];
    const prevOff = d - 1;
    const k = x - y;

    let prevK: number;
    if (k === -d || (k !== d && prev[prevOff + k - 1] < prev[prevOff + k + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }

    const prevX = prev[prevOff + prevK];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x--;
      y--;
      revKinds.push(0);
      revIdx.push(prefix + x);
    }

    if (x === prevX) {
      y--;
      revKinds.push(2);
      revIdx.push(prefix + y);
    } else {
      x--;
      revKinds.push(1);
      revIdx.push(prefix + x);
    }
  }

  while (x > 0 && y > 0) {
    x--;
    y--;
    revKinds.push(0);
    revIdx.push(prefix + x);
  }

  // 6. Assemble final DiffOp array (prefix + middle + suffix)
  const midCount = revKinds.length;
  const out = new Array<DiffOp>(prefix + midCount + suffix);
  let outIdx = 0;

  for (let i = 0; i < prefix; i++) {
    out[outIdx++] = { op: "equal", line: a[i] };
  }
  for (let i = midCount - 1; i >= 0; i--) {
    const kind = revKinds[i];
    const srcIdx = revIdx[i];
    if (kind === 0) {
      out[outIdx++] = { op: "equal", line: a[srcIdx] };
    } else if (kind === 1) {
      out[outIdx++] = { op: "delete", line: a[srcIdx] };
    } else {
      out[outIdx++] = { op: "insert", line: b[srcIdx] };
    }
  }
  for (let i = nTotal - suffix; i < nTotal; i++) {
    out[outIdx++] = { op: "equal", line: a[i] };
  }

  return out;
}
