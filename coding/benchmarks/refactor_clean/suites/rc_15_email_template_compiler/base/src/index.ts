import type { AstNode } from "./ast.ts";
import { TemplateAstParser } from "./parser.ts";
import { TemplateError, TemplateTokenizer, type TemplateErrorCode } from "./tokens.ts";
import { HtmlEscapingVisitor, TemplateRenderVisitor } from "./visitor.ts";

export { TemplateError };
export type { TemplateErrorCode };

export interface CompileOptions {
  readonly allowRaw?: boolean;
}

export interface RenderOptions {
  readonly strictVariables?: boolean;
}

export interface CompiledTemplate {
  render(context: Readonly<Record<string, unknown>>, options?: RenderOptions): string;
}

class EmailTemplateEngine {
  private readonly tokenizer = new TemplateTokenizer();
  private readonly parser = new TemplateAstParser();
  private readonly escaper = new HtmlEscapingVisitor();

  public escape(input: string): string {
    return this.escaper.escape(input);
  }

  public compile(source: string, options?: CompileOptions): CompiledTemplate {
    const tokens = this.tokenizer.tokenize(source);
    const ast: readonly AstNode[] = this.parser.parse(tokens, options?.allowRaw ?? false);
    return {
      render(context: Readonly<Record<string, unknown>>, renderOptions?: RenderOptions): string {
        const visitor = new TemplateRenderVisitor(renderOptions?.strictVariables ?? false);
        return visitor.renderNodes(ast, [{ value: context }]);
      },
    };
  }
}

const DEFAULT_ENGINE = new EmailTemplateEngine();

export function escapeHtml(input: string): string {
  return DEFAULT_ENGINE.escape(input);
}

export function compileTemplate(source: string, options?: CompileOptions): CompiledTemplate {
  return DEFAULT_ENGINE.compile(source, options);
}

export function renderTemplate(
  source: string,
  context: Readonly<Record<string, unknown>>,
  options?: CompileOptions & RenderOptions,
): string {
  return DEFAULT_ENGINE.compile(source, options).render(context, options);
}
