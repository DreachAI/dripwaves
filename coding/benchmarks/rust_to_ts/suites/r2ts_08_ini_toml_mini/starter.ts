export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type TomlTable = ReadonlyMap<string, TomlValue>;

export type TomlValue =
  | { readonly kind: "Str"; readonly value: string }
  | { readonly kind: "Int"; readonly value: bigint }
  | { readonly kind: "Bool"; readonly value: boolean }
  | { readonly kind: "Array"; readonly value: readonly TomlValue[] }
  | { readonly kind: "Table"; readonly value: TomlTable };

export type TomlErrorCode =
  | "DuplicateKey"
  | "DuplicateTable"
  | "TypeConflict"
  | "UnterminatedString"
  | "InvalidEscape"
  | "InvalidNumber"
  | "NumberOverflow"
  | "UnexpectedToken"
  | "InvalidKey"
  | "TrailingCommaInInlineTable"
  | "NewlineInInlineTable";

export interface TomlError {
  readonly code: TomlErrorCode;
  readonly line: number;
}

export function parseToml(input: string): Result<TomlTable, TomlError> {
  void input;
  throw new Error("not implemented");
}
