import { parseTemplate, type Node } from "./compiler.ts";

export type TemplateErrorCode =
  | "UNCLOSED_TAG" | "EMPTY_EXPRESSION" | "RAW_NOT_ALLOWED" | "UNEXPECTED_TAG"
  | "MISMATCHED_CLOSE" | "DUPLICATE_ELSE" | "UNCLOSED_BLOCK" | "FORBIDDEN_PATH" | "MISSING_VAR";

export class TemplateError extends Error {
  public readonly code: TemplateErrorCode;
  public readonly line: number;
  public readonly column: number;
  public constructor(code: TemplateErrorCode, message: string, line: number, column: number) {
    super(message);
    this.name = "TemplateError";
    this.code = code;
    this.line = line;
    this.column = column;
  }
}

export interface CompileOptions { readonly allowRaw?: boolean }
export interface RenderOptions { readonly strictVariables?: boolean }
export interface CompiledTemplate { render(context: Readonly<Record<string, unknown>>, options?: RenderOptions): string }
interface Scope { readonly value: unknown; readonly index?: number; readonly first?: boolean; readonly last?: boolean }

const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);
const HTML_MAP: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export function escapeHtml(input: string): string { return input.replace(/[&<>"']/g, (ch) => HTML_MAP[ch] ?? ch); }

const walk = (root: unknown, segs: readonly string[]): { readonly exists: boolean; readonly value: unknown } => {
  let cur: unknown = root;
  for (const seg of segs) {
    if (typeof cur !== "object" || cur === null || !Object.hasOwn(cur, seg)) return { exists: false, value: undefined };
    const hit = Object.entries(cur).find(([k]) => k === seg);
    if (!hit) return { exists: false, value: undefined };
    cur = hit[1];
  }
  return { exists: true, value: cur };
};

const resolve = (path: string, scopes: readonly Scope[], line: number, col: number): { readonly exists: boolean; readonly value: unknown } => {
  const top = scopes[scopes.length - 1];
  if (path === "@index") return top?.index !== undefined ? { exists: true, value: top.index } : { exists: false, value: undefined };
  if (path === "@first") return top?.first !== undefined ? { exists: true, value: top.first } : { exists: false, value: undefined };
  if (path === "@last") return top?.last !== undefined ? { exists: true, value: top.last } : { exists: false, value: undefined };
  if (path === "this") return top !== undefined ? { exists: true, value: top.value } : { exists: false, value: undefined };
  let idx = scopes.length - 1;
  let rest = path;
  let explicit = false;
  while (rest.startsWith("../")) { explicit = true; idx -= 1; rest = rest.slice(3); }
  if (idx < 0) return { exists: false, value: undefined };
  const segs = rest.split(".");
  for (const seg of segs) if (FORBIDDEN.has(seg)) throw new TemplateError("FORBIDDEN_PATH", `Forbidden path segment: ${seg}`, line, col);
  if (segs[0] === "this") return walk(scopes[idx]?.value, segs.slice(1));
  if (explicit) return walk(scopes[idx]?.value, segs);
  for (let i = idx; i >= 0; i -= 1) {
    const found = walk(scopes[i]?.value, segs);
    if (found.exists) return found;
  }
  return { exists: false, value: undefined };
};

const isTruthy = (v: unknown): boolean =>
  !(v === false || v === null || v === undefined || v === "" || v === 0 || (typeof v === "number" && Number.isNaN(v)) || (Array.isArray(v) && v.length === 0));

const toStr = (v: unknown): string =>
  v === null || v === undefined ? "" : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" || typeof v === "bigint" ? String(v) : JSON.stringify(v);

function renderNodes(nodes: readonly Node[], scopes: readonly Scope[], strict: boolean): string {
  let out = "";
  for (const n of nodes) {
    if (n.k === "text") { out += n.v; continue; }
    const found = resolve(n.path, scopes, n.line, n.col);
    if (n.k === "if") {
      out += renderNodes(found.exists && isTruthy(found.value) ? n.a : n.b, scopes, strict);
    } else if (n.k === "each") {
      if (found.exists && Array.isArray(found.value) && found.value.length > 0) {
        const len = found.value.length;
        for (let i = 0; i < len; i += 1) {
          out += renderNodes(n.a, [...scopes, { value: found.value[i], index: i, first: i === 0, last: i === len - 1 }], strict);
        }
      } else {
        out += renderNodes(n.b, scopes, strict);
      }
    } else {
      if (!found.exists) {
        if (strict) throw new TemplateError("MISSING_VAR", `Missing template variable: ${n.path}`, n.line, n.col);
        continue;
      }
      const text = toStr(found.value);
      out += n.k === "raw" ? text : escapeHtml(text);
    }
  }
  return out;
}

export function compileTemplate(source: string, options?: CompileOptions): CompiledTemplate {
  const ast = parseTemplate(source, options?.allowRaw ?? false);
  return { render: (context, renderOptions) => renderNodes(ast, [{ value: context }], renderOptions?.strictVariables ?? false) };
}

export function renderTemplate(source: string, context: Readonly<Record<string, unknown>>, options?: CompileOptions & RenderOptions): string {
  return compileTemplate(source, options).render(context, options);
}
