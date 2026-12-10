export type SearchRow = { tenant: string; status: string; title: string; tags: readonly string[] };
export type Predicate = (row: SearchRow) => boolean;
export type Token = {
  kind: "word" | "string" | "symbol" | "eof";
  text: string;
  position: number;
};
export type Node =
  | { kind: "AND" | "OR"; left: Node; right: Node }
  | { kind: "NOT"; child: Node }
  | { kind: "exact"; field: "status" | "tag"; value: string }
  | { kind: "contains"; value: string };
export function fail(code: string, at: number): never {
  throw new SyntaxError(`${code}:${at}`);
}
