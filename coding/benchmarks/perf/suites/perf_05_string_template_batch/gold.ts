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

function fastEscapeHtml(s: string): string {
  const len = s.length;
  let last = 0;
  let out = "";
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    let rep: string;
    if (c === 38) rep = "&amp;";
    else if (c === 60) rep = "&lt;";
    else if (c === 62) rep = "&gt;";
    else if (c === 34) rep = "&quot;";
    else if (c === 39) rep = "&#39;";
    else continue;
    if (last === 0) out = s.slice(0, i) + rep;
    else out += s.slice(last, i) + rep;
    last = i + 1;
  }
  if (last === 0) return s;
  return last < len ? out + s.slice(last) : out;
}

interface CompiledSlot {
  readonly k0: string;
  readonly k1: string | null;
  readonly k2: string | null;
  readonly rest: readonly string[] | null;
  readonly escape: boolean;
  readonly fallback: string; // pre-escaped if escape === true
}

function parseSlot(inner: string, escape: boolean): CompiledSlot {
  const pipe = inner.indexOf("|");
  const expr = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
  const rawFallback = pipe === -1 ? "" : inner.slice(pipe + 1);
  const fallback = escape ? fastEscapeHtml(rawFallback) : rawFallback;

  const dot1 = expr.indexOf(".");
  if (dot1 === -1) {
    return { k0: expr, k1: null, k2: null, rest: null, escape, fallback };
  }
  const dot2 = expr.indexOf(".", dot1 + 1);
  if (dot2 === -1) {
    return {
      k0: expr.slice(0, dot1),
      k1: expr.slice(dot1 + 1),
      k2: null,
      rest: null,
      escape,
      fallback,
    };
  }
  const dot3 = expr.indexOf(".", dot2 + 1);
  if (dot3 === -1) {
    return {
      k0: expr.slice(0, dot1),
      k1: expr.slice(dot1 + 1, dot2),
      k2: expr.slice(dot2 + 1),
      rest: null,
      escape,
      fallback,
    };
  }
  const parts = expr.split(".");
  return {
    k0: parts[0],
    k1: parts[1],
    k2: parts[2],
    rest: parts.slice(3),
    escape,
    fallback,
  };
}

function evalSlot(ctx: TemplateContext, slot: CompiledSlot): string {
  let cur: TemplateValue = ctx[slot.k0];
  if (slot.k1 !== null) {
    if (cur === null || cur === undefined || typeof cur !== "object") {
      return slot.fallback;
    }
    cur = cur[slot.k1];
    if (slot.k2 !== null) {
      if (cur === null || cur === undefined || typeof cur !== "object") {
        return slot.fallback;
      }
      cur = cur[slot.k2];
      if (slot.rest !== null) {
        const rest = slot.rest;
        for (let i = 0; i < rest.length; i++) {
          if (cur === null || cur === undefined || typeof cur !== "object") {
            return slot.fallback;
          }
          cur = cur[rest[i]];
        }
      }
    }
  }
  if (cur === undefined || cur === null) return slot.fallback;
  if (typeof cur === "string") {
    return slot.escape ? fastEscapeHtml(cur) : cur;
  }
  if (typeof cur === "object") return "";
  return String(cur);
}

export function compileTemplate(template: string): (ctx: TemplateContext) => string {
  const literals: string[] = [];
  const slots: CompiledSlot[] = [];

  const len = template.length;
  let pos = 0;
  let litStart = 0;

  while (pos < len) {
    const open = template.indexOf("{{", pos);
    if (open === -1) break;

    if (open + 2 < len && template.charCodeAt(open + 2) === 123) {
      // Triple brace {{{...}}}
      const close = template.indexOf("}}}", open + 3);
      if (close !== -1) {
        const inner = template.slice(open + 3, close);
        if (inner.indexOf("{") === -1 && inner.indexOf("}") === -1 && inner.length > 0) {
          literals.push(template.slice(litStart, open));
          slots.push(parseSlot(inner, false));
          pos = close + 3;
          litStart = pos;
          continue;
        }
      }
    }

    const close = template.indexOf("}}", open + 2);
    if (close === -1) break;
    const inner = template.slice(open + 2, close);
    if (inner.indexOf("{") === -1 && inner.indexOf("}") === -1 && inner.length > 0) {
      literals.push(template.slice(litStart, open));
      slots.push(parseSlot(inner, true));
      pos = close + 2;
      litStart = pos;
    } else {
      pos = open + 2;
    }
  }

  literals.push(template.slice(litStart));

  const slotCount = slots.length;
  if (slotCount === 0) {
    const fixed = literals[0];
    return () => fixed;
  }
  if (slotCount === 1) {
    const l0 = literals[0];
    const l1 = literals[1];
    const s0 = slots[0];
    return (ctx: TemplateContext) => l0 + evalSlot(ctx, s0) + l1;
  }

  return (ctx: TemplateContext): string => {
    let res = literals[0];
    for (let i = 0; i < slotCount; i++) {
      res += evalSlot(ctx, slots[i]) + literals[i + 1];
    }
    return res;
  };
}

export function renderBatch(
  templates: readonly string[],
  jobs: readonly RenderJob[]
): string[] {
  const compiled = new Array<(ctx: TemplateContext) => string>(templates.length);
  for (let i = 0; i < templates.length; i++) {
    compiled[i] = compileTemplate(templates[i]);
  }
  const n = jobs.length;
  const out = new Array<string>(n);
  for (let i = 0; i < n; i++) {
    const job = jobs[i];
    out[i] = compiled[job.templateIndex](job.context);
  }
  return out;
}
