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

export function diffLines(
  oldText: string,
  newText: string,
  contextLines?: number,
): UnifiedDiff {
  void oldText;
  void newText;
  void contextLines;
  throw new Error("not implemented");
}

export function formatUnifiedDiff(
  diff: UnifiedDiff,
  oldLabel: string,
  newLabel: string,
): string {
  void diff;
  void oldLabel;
  void newLabel;
  throw new Error("not implemented");
}

export function parseUnifiedDiff(patch: string): Result<UnifiedDiff, PatchError> {
  void patch;
  throw new Error("not implemented");
}

export function applyUnifiedDiff(
  original: string,
  diff: UnifiedDiff,
): Result<string, PatchError> {
  void original;
  void diff;
  throw new Error("not implemented");
}
