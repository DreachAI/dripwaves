import type { AstNode } from "./ast.ts";
import { TemplateError } from "./tokens.ts";

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
export interface ScopeFrame { readonly value: unknown; readonly index?: number; readonly first?: boolean; readonly last?: boolean }

export class HtmlEscapingVisitor {
  public escape(input: string): string {
    return input.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
}

export class TemplateRenderVisitor {
  private readonly escaper = new HtmlEscapingVisitor();
  private readonly strictVariables: boolean;
  public constructor(strictVariables: boolean) { this.strictVariables = strictVariables; }

  public renderNodes(nodes: readonly AstNode[], scopes: readonly ScopeFrame[]): string {
    let out = "";
    for (const node of nodes) out += this.visitNode(node, scopes);
    return out;
  }

  private visitNode(node: AstNode, scopes: readonly ScopeFrame[]): string {
    if (node.type === "text") return node.value;
    if (node.type === "var" || node.type === "raw") {
      const found = this.resolvePath(node.path, scopes, node.line, node.column);
      if (!found.exists) {
        if (this.strictVariables) throw new TemplateError("MISSING_VAR", `Missing template variable: ${node.path}`, node.line, node.column);
        return "";
      }
      const str = this.stringifyValue(found.value);
      return node.type === "raw" ? str : this.escaper.escape(str);
    }
    if (node.type === "if") {
      const found = this.resolvePath(node.path, scopes, node.line, node.column);
      return this.renderNodes(found.exists && this.isTruthy(found.value) ? node.consequent : node.alternate, scopes);
    }
    const found = this.resolvePath(node.path, scopes, node.line, node.column);
    if (!found.exists || !Array.isArray(found.value) || found.value.length === 0) return this.renderNodes(node.empty, scopes);
    let out = "";
    for (let i = 0; i < found.value.length; i += 1) {
      out += this.renderNodes(node.body, [...scopes, { value: found.value[i], index: i, first: i === 0, last: i === found.value.length - 1 }]);
    }
    return out;
  }

  private stringifyValue(value: unknown): string {
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
    return JSON.stringify(value);
  }

  private isTruthy(value: unknown): boolean {
    if (value === false || value === null || value === undefined || value === "" || value === 0) return false;
    if (typeof value === "number" && Number.isNaN(value)) return false;
    return !Array.isArray(value) || value.length > 0;
  }

  private resolvePath(path: string, scopes: readonly ScopeFrame[], line: number, column: number): { readonly exists: boolean; readonly value: unknown } {
    const top = scopes[scopes.length - 1];
    if (path === "@index") return top?.index !== undefined ? { exists: true, value: top.index } : { exists: false, value: undefined };
    if (path === "@first") return top?.first !== undefined ? { exists: true, value: top.first } : { exists: false, value: undefined };
    if (path === "@last") return top?.last !== undefined ? { exists: true, value: top.last } : { exists: false, value: undefined };
    if (path === "this") return top !== undefined ? { exists: true, value: top.value } : { exists: false, value: undefined };

    let scopeIdx = scopes.length - 1;
    let remaining = path;
    let explicitParent = false;
    while (remaining.startsWith("../")) { explicitParent = true; scopeIdx -= 1; remaining = remaining.slice(3); }
    if (scopeIdx < 0) return { exists: false, value: undefined };

    const segments = remaining.split(".");
    for (const seg of segments) {
      if (FORBIDDEN_SEGMENTS.has(seg)) throw new TemplateError("FORBIDDEN_PATH", `Forbidden path segment: ${seg}`, line, column);
    }
    if (segments[0] === "this") return this.walkObject(scopes[scopeIdx]?.value, segments.slice(1));
    if (explicitParent) return this.walkObject(scopes[scopeIdx]?.value, segments);
    for (let i = scopeIdx; i >= 0; i -= 1) {
      const candidate = this.walkObject(scopes[i]?.value, segments);
      if (candidate.exists) return candidate;
    }
    return { exists: false, value: undefined };
  }

  private walkObject(root: unknown, segments: readonly string[]): { readonly exists: boolean; readonly value: unknown } {
    let current: unknown = root;
    for (const seg of segments) {
      if (typeof current !== "object" || current === null || !Object.hasOwn(current, seg)) return { exists: false, value: undefined };
      const entry = Object.entries(current).find(([k]) => k === seg);
      if (entry === undefined) return { exists: false, value: undefined };
      current = entry[1];
    }
    return { exists: true, value: current };
  }
}
