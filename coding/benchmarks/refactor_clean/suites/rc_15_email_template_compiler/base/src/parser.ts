import { AstNodeFactory, type AstNode } from "./ast.ts";
import { TemplateError, type TemplateToken } from "./tokens.ts";

interface BlockFrame {
  readonly kind: "if" | "each";
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly primary: AstNode[];
  readonly secondary: AstNode[];
  inElse: boolean;
}

export class TemplateAstParser {
  private readonly factory = new AstNodeFactory();

  public parse(tokens: readonly TemplateToken[], allowRaw: boolean): readonly AstNode[] {
    const root: AstNode[] = [];
    const stack: BlockFrame[] = [];

    const currentTarget = (): AstNode[] => {
      const top = stack[stack.length - 1];
      if (top === undefined) return root;
      return top.inElse ? top.secondary : top.primary;
    };

    for (const token of tokens) {
      if (token.kind === "text") {
        currentTarget().push(this.factory.createText(token.value));
      } else if (token.kind === "var") {
        currentTarget().push(this.factory.createVar(token.value, token.line, token.column));
      } else if (token.kind === "raw") {
        if (!allowRaw) {
          throw new TemplateError("RAW_NOT_ALLOWED", "Raw triple-brace interpolation is disabled", token.line, token.column);
        }
        currentTarget().push(this.factory.createRaw(token.value, token.line, token.column));
      } else if (token.kind === "if" || token.kind === "each") {
        stack.push({
          kind: token.kind,
          path: token.value,
          line: token.line,
          column: token.column,
          primary: [],
          secondary: [],
          inElse: false,
        });
      } else if (token.kind === "else") {
        const top = stack[stack.length - 1];
        if (top === undefined) {
          throw new TemplateError("UNEXPECTED_TAG", "Unexpected {{else}} outside block", token.line, token.column);
        }
        if (top.inElse) {
          throw new TemplateError("DUPLICATE_ELSE", "Duplicate {{else}} in block", token.line, token.column);
        }
        top.inElse = true;
      } else if (token.kind === "end_if" || token.kind === "end_each") {
        const expectedKind = token.kind === "end_if" ? "if" : "each";
        const top = stack.pop();
        if (top === undefined) {
          throw new TemplateError("UNEXPECTED_TAG", `Unexpected {{/${expectedKind}}}`, token.line, token.column);
        }
        if (top.kind !== expectedKind) {
          throw new TemplateError("MISMATCHED_CLOSE", `Expected {{/${top.kind}}} but got {{/${expectedKind}}}`, token.line, token.column);
        }
        const node =
          top.kind === "if"
            ? this.factory.createIf(top.path, top.primary, top.secondary, top.line, top.column)
            : this.factory.createEach(top.path, top.primary, top.secondary, top.line, top.column);
        currentTarget().push(node);
      }
    }

    const unclosed = stack[stack.length - 1];
    if (unclosed !== undefined) {
      throw new TemplateError("UNCLOSED_BLOCK", `Unclosed {{#${unclosed.kind}}} block`, unclosed.line, unclosed.column);
    }
    return root;
  }
}
