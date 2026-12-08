export type AstNode =
  | { readonly type: "text"; readonly value: string }
  | { readonly type: "var"; readonly path: string; readonly line: number; readonly column: number }
  | { readonly type: "raw"; readonly path: string; readonly line: number; readonly column: number }
  | { readonly type: "if"; readonly path: string; readonly consequent: readonly AstNode[]; readonly alternate: readonly AstNode[]; readonly line: number; readonly column: number }
  | { readonly type: "each"; readonly path: string; readonly body: readonly AstNode[]; readonly empty: readonly AstNode[]; readonly line: number; readonly column: number };

export class AstNodeFactory {
  public createText(value: string): AstNode { return { type: "text", value }; }
  public createVar(path: string, line: number, column: number): AstNode { return { type: "var", path, line, column }; }
  public createRaw(path: string, line: number, column: number): AstNode { return { type: "raw", path, line, column }; }
  public createIf(path: string, consequent: readonly AstNode[], alternate: readonly AstNode[], line: number, column: number): AstNode {
    return { type: "if", path, consequent, alternate, line, column };
  }
  public createEach(path: string, body: readonly AstNode[], empty: readonly AstNode[], line: number, column: number): AstNode {
    return { type: "each", path, body, empty, line, column };
  }
}
