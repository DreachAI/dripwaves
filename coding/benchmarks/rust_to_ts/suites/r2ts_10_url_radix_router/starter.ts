export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type HttpMethod =
  | "DELETE"
  | "GET"
  | "HEAD"
  | "OPTIONS"
  | "PATCH"
  | "POST"
  | "PUT";

export type RouteError =
  | "InvalidPath"
  | "EmptyParamName"
  | "WildcardNotTerminal"
  | "DuplicateParamName"
  | "ParamNameConflict"
  | "DuplicateRoute";

export type MatchOutcome =
  | {
      readonly kind: "Matched";
      readonly handlerId: string;
      readonly params: ReadonlyMap<string, string>;
    }
  | {
      readonly kind: "MethodNotAllowed";
      readonly allowed: readonly HttpMethod[];
    }
  | { readonly kind: "NotFound" };

export interface Router {
  insert(method: HttpMethod, pattern: string, handlerId: string): Result<null, RouteError>;
  matchRoute(method: HttpMethod, path: string): MatchOutcome;
}

export function createRouter(): Router {
  throw new Error("not implemented");
}
