export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type QueryNode =
  | { readonly kind: "Term"; readonly value: string; readonly prefix: boolean }
  | { readonly kind: "Phrase"; readonly terms: readonly string[]; readonly prefix: boolean }
  | { readonly kind: "Near"; readonly terms: readonly QueryNode[]; readonly distance: number }
  | {
      readonly kind: "ColFilter";
      readonly columns: readonly string[];
      readonly negated: boolean;
      readonly expr: QueryNode;
    }
  | { readonly kind: "Not"; readonly left: QueryNode; readonly right: QueryNode }
  | { readonly kind: "And"; readonly left: QueryNode; readonly right: QueryNode }
  | { readonly kind: "Or"; readonly left: QueryNode; readonly right: QueryNode };

export type QueryErrorCode =
  | "EmptyQuery"
  | "UnterminatedString"
  | "EmptyPhrase"
  | "UnexpectedToken"
  | "UnclosedParen"
  | "UnclosedBrace"
  | "InvalidColumnFilter"
  | "InvalidNearDistance"
  | "NearRequiresTwoTerms"
  | "UnexpectedOperator";

export interface QueryError {
  readonly code: QueryErrorCode;
  readonly byteOffset: number;
}

export function parseQuery(input: string): Result<QueryNode, QueryError> {
  void input;
  throw new Error("not implemented");
}

export function formatQuery(node: QueryNode): string {
  void node;
  throw new Error("not implemented");
}
