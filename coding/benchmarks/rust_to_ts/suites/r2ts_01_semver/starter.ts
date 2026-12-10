export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type PreId =
  | { readonly kind: "Numeric"; readonly value: bigint }
  | { readonly kind: "AlphaNumeric"; readonly value: string };

export interface SemVer {
  readonly major: bigint;
  readonly minor: bigint;
  readonly patch: bigint;
  readonly pre: readonly PreId[];
  readonly build: readonly string[];
}

export type SemVerError =
  | "Empty"
  | "InvalidCore"
  | "LeadingZero"
  | "NumberOverflow"
  | "EmptyPreRelease"
  | "InvalidPreRelease"
  | "EmptyBuild"
  | "InvalidBuild"
  | "InvalidRange";

export type RangeOp = "Exact" | "Gt" | "Gte" | "Lt" | "Lte" | "Caret" | "Tilde";

export interface Comparator {
  readonly op: RangeOp;
  readonly version: SemVer;
}

export interface VersionReq {
  readonly groups: readonly (readonly Comparator[])[];
}

export function parseSemver(input: string): Result<SemVer, SemVerError> {
  void input;
  throw new Error("not implemented");
}

export function formatSemver(version: SemVer): string {
  void version;
  throw new Error("not implemented");
}

export function compareSemver(a: SemVer, b: SemVer): -1 | 0 | 1 {
  void a;
  void b;
  throw new Error("not implemented");
}

export function parseReq(input: string): Result<VersionReq, SemVerError> {
  void input;
  throw new Error("not implemented");
}

export function matchesReq(version: SemVer, req: VersionReq): boolean {
  void version;
  void req;
  throw new Error("not implemented");
}
