export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type GlobError =
  | "EmptyPattern"
  | "UnclosedCharClass"
  | "EmptyCharClass"
  | "InvalidRange"
  | "TrailingEscape";

export type Token =
  | { readonly kind: "Literal"; readonly char: string }
  | { readonly kind: "AnyChar" }
  | { readonly kind: "Star" }
  | { readonly kind: "DoubleStar" }
  | { readonly kind: "DoubleStarSlash" }
  | {
      readonly kind: "CharClass";
      readonly negated: boolean;
      readonly ranges: readonly (readonly [string, string])[];
    };

export interface GlobPattern {
  readonly raw: string;
  readonly negated: boolean;
  readonly dirOnly: boolean;
  readonly anchored: boolean;
  readonly tokens: readonly Token[];
}

export interface IgnoreRules {
  readonly rules: readonly GlobPattern[];
}

export function compilePattern(raw: string): Result<GlobPattern, GlobError> {
  void raw;
  throw new Error("not implemented");
}

export function matchGlob(pattern: GlobPattern, path: string, isDir?: boolean): boolean {
  void pattern;
  void path;
  void isDir;
  throw new Error("not implemented");
}

export function parseIgnoreRules(source: string): Result<IgnoreRules, GlobError> {
  void source;
  throw new Error("not implemented");
}

export function isIgnored(rules: IgnoreRules, path: string, isDir?: boolean): boolean {
  void rules;
  void path;
  void isDir;
  throw new Error("not implemented");
}
