export type DiffOpKind = "equal" | "delete" | "insert";

export interface DiffOp {
  readonly op: DiffOpKind;
  readonly line: string;
}

/**
 * Naive O(N*M) bottom-up DP LCS line diff.
 */
export function diffLines(a: readonly string[], b: readonly string[]): DiffOp[] {
  const n = a.length;
  const m = b.length;
  const stride = m + 1;
  const dp = new Uint16Array((n + 1) * stride);

  for (let i = n - 1; i >= 0; i--) {
    const ai = a[i];
    const rowOff = i * stride;
    const nextRowOff = (i + 1) * stride;
    for (let j = m - 1; j >= 0; j--) {
      if (ai === b[j]) {
        dp[rowOff + j] = dp[nextRowOff + j + 1] + 1;
      } else {
        const down = dp[nextRowOff + j];
        const right = dp[rowOff + j + 1];
        dp[rowOff + j] = down >= right ? down : right;
      }
    }
  }

  const out: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: "equal", line: a[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      out.push({ op: "delete", line: a[i] });
      i++;
    } else {
      out.push({ op: "insert", line: b[j] });
      j++;
    }
  }
  while (i < n) {
    out.push({ op: "delete", line: a[i++] });
  }
  while (j < m) {
    out.push({ op: "insert", line: b[j++] });
  }
  return out;
}
