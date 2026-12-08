import { Lexer } from "./lexer.ts";
import { AstBuilder } from "./parser.ts";
import { VisitorAdapter } from "./visitors.ts";
import type { Predicate, SearchRow } from "./model.ts";
export type { Predicate, SearchRow } from "./model.ts";

class FilterFacade {
  compile(tenant: string, input: string): Predicate {
    const lexer = new Lexer();
    const tokens = lexer.tokenize(input);
    const parser = new AstBuilder(tokens);
    const ast = parser.build();
    const visitor = new VisitorAdapter();
    const evaluator = visitor.convert(ast);
    return (row: SearchRow) => {
      if (row.tenant !== tenant) {
        return false;
      }
      return evaluator(row);
    };
  }
}
export function compileFilter(tenant: string, input: string): Predicate {
  return new FilterFacade().compile(tenant, input);
}
