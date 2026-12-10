import { fail } from "./model.ts";
import type { Node, Token } from "./model.ts";

export class AstBuilder {
  private cursor = 0;
  private readonly tokens: readonly Token[];
  constructor(tokens: readonly Token[]) {
    this.tokens = tokens;
  }
  private peek(): Token {
    const token = this.tokens[this.cursor];
    if (token === undefined) {
      throw new Error("missing eof");
    }
    return token;
  }
  private accept(kind: Token["kind"], text: string): boolean {
    const token = this.peek();
    if (token.kind === kind && token.text === text) {
      this.cursor = this.cursor + 1;
      return true;
    }
    return false;
  }
  private term(): Node {
    if (this.accept("word", "NOT")) {
      const child = this.term();
      return { kind: "NOT", child: child };
    }
    if (this.accept("symbol", "(")) {
      const nested = this.disjunction();
      if (!this.accept("symbol", ")")) {
        fail("PAREN", this.peek().position);
      }
      return nested;
    }
    const field = this.peek();
    if (field.kind !== "word" || (field.text !== "status" && field.text !== "title" && field.text !== "tag")) {
      fail("FIELD", field.position);
    }
    this.cursor += 1;
    const operator = field.text === "title" ? "~" : "=";
    if (!this.accept("symbol", operator)) {
      fail("OP", this.peek().position);
    }
    const value = this.peek();
    if (value.kind !== "string") {
      fail("VALUE", value.position);
    }
    this.cursor += 1;
    if (field.text === "title") {
      return { kind: "contains", value: value.text };
    }
    return { kind: "exact", field: field.text, value: value.text };
  }
  private conjunction(): Node {
    let expression = this.term();
    while (this.accept("word", "AND")) {
      const right = this.term();
      expression = { kind: "AND", left: expression, right: right };
    }
    return expression;
  }
  private disjunction(): Node {
    let expression = this.conjunction();
    while (this.accept("word", "OR")) {
      const right = this.conjunction();
      expression = { kind: "OR", left: expression, right: right };
    }
    return expression;
  }
  build(): Node {
    const tree = this.disjunction();
    const after = this.peek();
    if (after.kind !== "eof") {
      fail("TRAILING", after.position);
    }
    return tree;
  }
}
