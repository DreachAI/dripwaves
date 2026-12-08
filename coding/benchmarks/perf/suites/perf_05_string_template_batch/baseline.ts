export type TemplateValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | TemplateContext;

export interface TemplateContext {
  readonly [key: string]: TemplateValue;
}

export interface RenderJob {
  readonly templateIndex: number;
  readonly context: TemplateContext;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function resolvePath(ctx: TemplateContext, pathExpr: string): TemplateValue {
  const parts = pathExpr.trim().split(".");
  let cur: TemplateValue = ctx;
  for (let i = 0; i < parts.length; i++) {
    if (cur === null || cur === undefined || typeof cur !== "object") {
      return undefined;
    }
    cur = (cur as TemplateContext)[parts[i]];
  }
  return cur;
}

function renderOne(template: string, ctx: TemplateContext): string {
  const rawRe = new RegExp("\\{\\{\\{([^{}]+)\\}\\}\\}", "g");
  const escRe = new RegExp("\\{\\{([^{}]+)\\}\\}", "g");

  const withRaw = template.replace(rawRe, (_match: string, inner: string) => {
    const pipe = inner.indexOf("|");
    const expr = pipe === -1 ? inner : inner.slice(0, pipe);
    const fallback = pipe === -1 ? "" : inner.slice(pipe + 1);
    const val = resolvePath(ctx, expr);
    if (val === undefined || val === null) return fallback;
    if (typeof val === "object") return "";
    return String(val);
  });

  return withRaw.replace(escRe, (_match: string, inner: string) => {
    const pipe = inner.indexOf("|");
    const expr = pipe === -1 ? inner : inner.slice(0, pipe);
    const fallback = pipe === -1 ? "" : inner.slice(pipe + 1);
    const val = resolvePath(ctx, expr);
    if (val === undefined || val === null) return escapeHtml(fallback);
    if (typeof val === "object") return "";
    return escapeHtml(String(val));
  });
}

export function compileTemplate(template: string): (ctx: TemplateContext) => string {
  return (ctx: TemplateContext) => renderOne(template, ctx);
}

export function renderBatch(
  templates: readonly string[],
  jobs: readonly RenderJob[]
): string[] {
  const out: string[] = [];
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    out.push(renderOne(templates[job.templateIndex], job.context));
  }
  return out;
}
