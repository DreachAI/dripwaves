export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type Value =
  | { readonly kind: "Null" }
  | { readonly kind: "Bool"; readonly value: boolean }
  | { readonly kind: "Int"; readonly value: bigint }
  | { readonly kind: "Str"; readonly value: string };

export type EvalError =
  | "LexError"
  | "ParseError"
  | "UnknownIdent"
  | "UnknownFunction"
  | "ArityMismatch"
  | "TypeError"
  | "DivByZero"
  | "IntOverflow"
  | "IndexOutOfBounds";

export type CustomFn = (args: readonly Value[]) => Result<Value, EvalError>;

export interface EvalEnv {
  readonly vars?: ReadonlyMap<string, Value>;
  readonly fns?: ReadonlyMap<string, CustomFn>;
}

export function evaluate(input: string, env?: EvalEnv): Result<Value, EvalError> {
  void input;
  void env;
  throw new Error("not implemented");
}
