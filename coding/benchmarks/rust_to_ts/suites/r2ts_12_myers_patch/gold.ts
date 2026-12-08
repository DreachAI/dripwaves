export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type DiffLine =
  | { readonly kind: "Context"; readonly text: string }
  | { readonly kind: "Delete"; readonly text: string }
  | { readonly kind: "Insert"; readonly text: string };

export interface Hunk {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly lines: readonly DiffLine[];
  readonly oldNoNewline: boolean;
  readonly newNoNewline: boolean;
}

export interface UnifiedDiff {
  readonly hunks: readonly Hunk[];
}

export type PatchErrorCode =
  | "InvalidHeader"
  | "InvalidLinePrefix"
  | "LineCountMismatch"
  | "HunkOutOfOrder"
  | "ContextMismatch"
  | "UnexpectedEof";

export interface PatchError {
  readonly code: PatchErrorCode;
  readonly hunkIndex: number;
  readonly line: number;
}

type EditOp =
  | { readonly kind: "Equal"; readonly oi: number; readonly ni: number }
  | { readonly kind: "Delete"; readonly oi: number; readonly ni: number }
  | { readonly kind: "Insert"; readonly oi: number; readonly ni: number };

function splitLinesExact(text: string): { readonly lines: string[]; readonly trailing: boolean } {
  if (text.length === 0) {
    return { lines: [], trailing: false };
  }
  const trailing = text.endsWith("\n");
  const body = trailing ? text.slice(0, -1) : text;
  return { lines: body.split("\n"), trailing };
}

function joinLinesExact(lines: readonly string[], trailing: boolean): string {
  if (lines.length === 0) return "";
  return trailing ? `${lines.join("\n")}\n` : lines.join("\n");
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function myersOps(oldLines: readonly string[], newLines: readonly string[]): EditOp[] {
  const n = oldLines.length;
  const m = newLines.length;
  const maxD = n + m;
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];

  let finished = false;
  for (let d = 0; d <= maxD && !finished; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const idx = k + offset;
      const vMinus = v[idx - 1] ?? 0;
      const vPlus = v[idx + 1] ?? 0;
      let x = k === -d || (k !== d && vMinus < vPlus) ? vPlus : vMinus + 1;
      let y = x - k;
      while (x < n && y < m && oldLines[x] === newLines[y]) {
        x += 1;
        y += 1;
      }
      v[idx] = x;
      if (x >= n && y >= m) {
        finished = true;
        break;
      }
    }
  }

  const ops: EditOp[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 1; d -= 1) {
    const prevV = trace[d];
    if (prevV === undefined) break;
    const k = x - y;
    const idx = k + offset;
    const vMinus = prevV[idx - 1] ?? 0;
    const vPlus = prevV[idx + 1] ?? 0;
    const prevK = k === -d || (k !== d && vMinus < vPlus) ? k + 1 : k - 1;
    const prevX = prevV[prevK + offset] ?? 0;
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      ops.push({ kind: "Equal", oi: x, ni: y });
    }
    if (x === prevX) {
      y -= 1;
      ops.push({ kind: "Insert", oi: x, ni: y });
    } else {
      x -= 1;
      ops.push({ kind: "Delete", oi: x, ni: y });
    }
  }
  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    ops.push({ kind: "Equal", oi: x, ni: y });
  }
  ops.reverse();
  return ops;
}

export function diffLines(
  oldText: string,
  newText: string,
  contextLines = 3,
): UnifiedDiff {
  const { lines: oldLines, trailing: oldTrailing } = splitLinesExact(oldText);
  const { lines: newLines, trailing: newTrailing } = splitLinesExact(newText);

  if (arraysEqual(oldLines, newLines) && oldTrailing === newTrailing) {
    return { hunks: [] };
  }

  const ops = myersOps(oldLines, newLines);
  if (oldTrailing !== newTrailing) {
    const last = ops[ops.length - 1];
    if (
      last !== undefined &&
      last.kind === "Equal" &&
      last.oi + 1 === oldLines.length &&
      last.ni + 1 === newLines.length
    ) {
      ops.pop();
      ops.push({ kind: "Delete", oi: last.oi, ni: last.ni });
      ops.push({ kind: "Insert", oi: last.oi + 1, ni: last.ni });
    }
  }

  const changeIndices: number[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (op !== undefined && op.kind !== "Equal") {
      changeIndices.push(i);
    }
  }
  if (changeIndices.length === 0) {
    return { hunks: [] };
  }

  const ctx = Math.max(0, Math.floor(contextLines));
  const ranges: Array<readonly [number, number]> = [];
  const firstChange = changeIndices[0] ?? 0;
  let grpStart = Math.max(0, firstChange - ctx);
  let grpEnd = Math.min(ops.length, firstChange + ctx + 1);
  for (let i = 1; i < changeIndices.length; i += 1) {
    const ci = changeIndices[i] ?? 0;
    const nextStart = Math.max(0, ci - ctx);
    const nextEnd = Math.min(ops.length, ci + ctx + 1);
    if (nextStart <= grpEnd) {
      grpEnd = nextEnd;
    } else {
      ranges.push([grpStart, grpEnd]);
      grpStart = nextStart;
      grpEnd = nextEnd;
    }
  }
  ranges.push([grpStart, grpEnd]);

  const hunks: Hunk[] = [];
  for (const [start, end] of ranges) {
    const lines: DiffLine[] = [];
    let oldCount = 0;
    let newCount = 0;
    let firstOld: number | null = null;
    let firstNew: number | null = null;
    let touchesOldEof = false;
    let touchesNewEof = false;

    for (let idx = start; idx < end; idx += 1) {
      const op = ops[idx];
      if (op === undefined) continue;
      if (firstOld === null) firstOld = op.oi;
      if (firstNew === null) firstNew = op.ni;

      if (op.kind === "Equal") {
        lines.push({ kind: "Context", text: oldLines[op.oi] ?? "" });
        oldCount += 1;
        newCount += 1;
        if (op.oi + 1 === oldLines.length) touchesOldEof = true;
        if (op.ni + 1 === newLines.length) touchesNewEof = true;
      } else if (op.kind === "Delete") {
        lines.push({ kind: "Delete", text: oldLines[op.oi] ?? "" });
        oldCount += 1;
        if (op.oi + 1 === oldLines.length) touchesOldEof = true;
      } else {
        lines.push({ kind: "Insert", text: newLines[op.ni] ?? "" });
        newCount += 1;
        if (op.ni + 1 === newLines.length) touchesNewEof = true;
      }
    }

    const fo = firstOld ?? 0;
    const fn = firstNew ?? 0;
    const oldStart = oldCount === 0 ? fo : fo + 1;
    const newStart = newCount === 0 ? fn : fn + 1;

    hunks.push({
      oldStart,
      oldCount,
      newStart,
      newCount,
      lines,
      oldNoNewline: touchesOldEof && !oldTrailing && oldLines.length > 0,
      newNoNewline: touchesNewEof && !newTrailing && newLines.length > 0,
    });
  }

  return { hunks };
}

export function formatUnifiedDiff(
  diff: UnifiedDiff,
  oldLabel: string,
  newLabel: string,
): string {
  if (diff.hunks.length === 0) return "";
  let out = `--- ${oldLabel}\n+++ ${newLabel}\n`;
  for (const hunk of diff.hunks) {
    out += `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@\n`;
    let lastOldIdx = -1;
    let lastNewIdx = -1;
    for (let idx = 0; idx < hunk.lines.length; idx += 1) {
      const l = hunk.lines[idx];
      if (l === undefined) continue;
      if (l.kind === "Context" || l.kind === "Delete") lastOldIdx = idx;
      if (l.kind === "Context" || l.kind === "Insert") lastNewIdx = idx;
    }

    for (let idx = 0; idx < hunk.lines.length; idx += 1) {
      const line = hunk.lines[idx];
      if (line === undefined) continue;
      if (line.kind === "Context") out += ` ${line.text}\n`;
      else if (line.kind === "Delete") out += `-${line.text}\n`;
      else out += `+${line.text}\n`;

      if (hunk.oldNoNewline && idx === lastOldIdx && idx !== lastNewIdx) {
        out += "\\ No newline at end of file\n";
      }
      if (hunk.newNoNewline && idx === lastNewIdx && idx !== lastOldIdx) {
        out += "\\ No newline at end of file\n";
      }
      if (hunk.oldNoNewline && hunk.newNoNewline && idx === lastOldIdx && idx === lastNewIdx) {
        out += "\\ No newline at end of file\n";
      }
    }
  }
  return out;
}

function parseUnsignedInt(s: string): number | null {
  if (s.length === 0) return null;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s.charCodeAt(i);
    if (ch < 48 || ch > 57) return null;
  }
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

function parseRange(token: string, prefix: string): readonly [number, number] | null {
  if (!token.startsWith(prefix)) return null;
  const rest = token.slice(1);
  const commaIdx = rest.indexOf(",");
  if (commaIdx === -1) {
    const start = parseUnsignedInt(rest);
    return start === null ? null : [start, 1];
  }
  const start = parseUnsignedInt(rest.slice(0, commaIdx));
  const count = parseUnsignedInt(rest.slice(commaIdx + 1));
  if (start === null || count === null) return null;
  return [start, count];
}

export function parseUnifiedDiff(patch: string): Result<UnifiedDiff, PatchError> {
  if (patch.trim().length === 0) {
    return { ok: true, value: { hunks: [] } };
  }
  const normalized = patch.endsWith("\n") ? patch.slice(0, -1) : patch;
  const rawLines = normalized.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  let i = 0;
  const hunks: Hunk[] = [];

  const firstLine = rawLines[0];
  if (firstLine !== undefined && firstLine.startsWith("--- ")) {
    i += 1;
    const secondLine = rawLines[1];
    if (secondLine === undefined || !secondLine.startsWith("+++ ")) {
      return {
        ok: false,
        error: { code: "InvalidHeader", hunkIndex: 0, line: i + 1 },
      };
    }
    i += 1;
  }

  while (i < rawLines.length) {
    const header = rawLines[i];
    const hunkIndex = hunks.length;
    const headerLine = i + 1;
    if (header === undefined || !header.startsWith("@@ ")) {
      return {
        ok: false,
        error: { code: "InvalidHeader", hunkIndex, line: headerLine },
      };
    }
    const afterOpen = header.slice(3);
    const closeIdx = afterOpen.indexOf(" @@");
    if (closeIdx === -1) {
      return {
        ok: false,
        error: { code: "InvalidHeader", hunkIndex, line: headerLine },
      };
    }
    const spec = afterOpen.slice(0, closeIdx).trim();
    const parts = spec.split(/\s+/);
    const p0 = parts[0];
    const p1 = parts[1];
    if (parts.length !== 2 || p0 === undefined || p1 === undefined) {
      return {
        ok: false,
        error: { code: "InvalidHeader", hunkIndex, line: headerLine },
      };
    }
    const oldRange = parseRange(p0, "-");
    const newRange = parseRange(p1, "+");
    if (oldRange === null || newRange === null) {
      return {
        ok: false,
        error: { code: "InvalidHeader", hunkIndex, line: headerLine },
      };
    }
    const [oldStart, oldCount] = oldRange;
    const [newStart, newCount] = newRange;
    i += 1;

    const lines: DiffLine[] = [];
    let seenOld = 0;
    let seenNew = 0;
    let oldNoNewline = false;
    let newNoNewline = false;

    while (i < rawLines.length) {
      const line = rawLines[i];
      if (line === undefined || line.startsWith("@@ ")) break;
      if (line === "\\ No newline at end of file") {
        const last = lines[lines.length - 1];
        if (last === undefined) {
          return {
            ok: false,
            error: { code: "InvalidLinePrefix", hunkIndex, line: i + 1 },
          };
        }
        if (last.kind === "Delete") oldNoNewline = true;
        else if (last.kind === "Insert") newNoNewline = true;
        else {
          oldNoNewline = true;
          newNoNewline = true;
        }
        i += 1;
        continue;
      }
      if (line.startsWith(" ")) {
        lines.push({ kind: "Context", text: line.slice(1) });
        seenOld += 1;
        seenNew += 1;
      } else if (line.startsWith("-")) {
        lines.push({ kind: "Delete", text: line.slice(1) });
        seenOld += 1;
      } else if (line.startsWith("+")) {
        lines.push({ kind: "Insert", text: line.slice(1) });
        seenNew += 1;
      } else {
        return {
          ok: false,
          error: { code: "InvalidLinePrefix", hunkIndex, line: i + 1 },
        };
      }
      i += 1;
    }

    if (seenOld !== oldCount || seenNew !== newCount) {
      return {
        ok: false,
        error: { code: "LineCountMismatch", hunkIndex, line: headerLine },
      };
    }

    hunks.push({
      oldStart,
      oldCount,
      newStart,
      newCount,
      lines,
      oldNoNewline,
      newNoNewline,
    });
  }

  return { ok: true, value: { hunks } };
}

export function applyUnifiedDiff(
  original: string,
  diff: UnifiedDiff,
): Result<string, PatchError> {
  if (diff.hunks.length === 0) {
    return { ok: true, value: original };
  }
  const { lines: oldLines, trailing: oldTrailing } = splitLinesExact(original);
  const outLines: string[] = [];
  let cursor = 0;
  let outTrailing = oldLines.length === 0 ? true : oldTrailing;

  for (let hunkIndex = 0; hunkIndex < diff.hunks.length; hunkIndex += 1) {
    const hunk = diff.hunks[hunkIndex];
    if (hunk === undefined) continue;

    let targetStart: number;
    if (hunk.oldCount === 0) {
      targetStart = hunk.oldStart;
    } else {
      if (hunk.oldStart === 0) {
        return {
          ok: false,
          error: { code: "InvalidHeader", hunkIndex, line: 0 },
        };
      }
      targetStart = hunk.oldStart - 1;
    }

    if (targetStart < cursor) {
      return {
        ok: false,
        error: { code: "HunkOutOfOrder", hunkIndex, line: targetStart + 1 },
      };
    }
    if (targetStart > oldLines.length) {
      return {
        ok: false,
        error: { code: "UnexpectedEof", hunkIndex, line: targetStart + 1 },
      };
    }

    for (let k = cursor; k < targetStart; k += 1) {
      const l = oldLines[k];
      if (l !== undefined) outLines.push(l);
    }

    let oldPos = targetStart;
    for (const dl of hunk.lines) {
      if (dl.kind === "Context") {
        if (oldPos >= oldLines.length) {
          return {
            ok: false,
            error: { code: "UnexpectedEof", hunkIndex, line: oldPos + 1 },
          };
        }
        if (oldLines[oldPos] !== dl.text) {
          return {
            ok: false,
            error: { code: "ContextMismatch", hunkIndex, line: oldPos + 1 },
          };
        }
        outLines.push(dl.text);
        oldPos += 1;
      } else if (dl.kind === "Delete") {
        if (oldPos >= oldLines.length) {
          return {
            ok: false,
            error: { code: "UnexpectedEof", hunkIndex, line: oldPos + 1 },
          };
        }
        if (oldLines[oldPos] !== dl.text) {
          return {
            ok: false,
            error: { code: "ContextMismatch", hunkIndex, line: oldPos + 1 },
          };
        }
        oldPos += 1;
      } else {
        outLines.push(dl.text);
      }
    }

    if (oldPos === oldLines.length) {
      if (hunk.oldNoNewline && oldTrailing) {
        return {
          ok: false,
          error: { code: "ContextMismatch", hunkIndex, line: oldLines.length },
        };
      }
      if (hunk.newNoNewline) {
        outTrailing = false;
      } else if (hunk.newCount > 0) {
        outTrailing = true;
      }
    }

    cursor = oldPos;
  }

  if (cursor < oldLines.length) {
    for (let k = cursor; k < oldLines.length; k += 1) {
      const l = oldLines[k];
      if (l !== undefined) outLines.push(l);
    }
    outTrailing = oldTrailing;
  }

  return {
    ok: true,
    value: outLines.length === 0 ? "" : joinLinesExact(outLines, outTrailing),
  };
}
