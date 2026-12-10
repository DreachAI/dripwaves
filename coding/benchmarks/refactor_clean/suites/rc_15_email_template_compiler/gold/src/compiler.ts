import { TemplateError } from "./index.ts";

export type Node =
  | { readonly k: "text"; readonly v: string }
  | { readonly k: "var" | "raw"; readonly path: string; readonly line: number; readonly col: number }
  | { readonly k: "if" | "each"; readonly path: string; readonly a: readonly Node[]; readonly b: readonly Node[]; readonly line: number; readonly col: number };

interface Frame {
  readonly k: "if" | "each";
  readonly path: string;
  readonly line: number;
  readonly col: number;
  readonly a: Node[];
  readonly b: Node[];
  inElse: boolean;
}

export function parseTemplate(source: string, allowRaw: boolean): readonly Node[] {
  const root: Node[] = [];
  const stack: Frame[] = [];
  const target = (): Node[] => {
    const top = stack[stack.length - 1];
    return top ? (top.inElse ? top.b : top.a) : root;
  };

  let pos = 0;
  let line = 1;
  let col = 1;
  const step = (text: string): void => {
    for (let i = 0; i < text.length; i += 1) {
      if (text[i] === "\n") { line += 1; col = 1; } else { col += 1; }
    }
  };

  while (pos < source.length) {
    const open = source.indexOf("{{", pos);
    if (open === -1) { target().push({ k: "text", v: source.slice(pos) }); break; }
    if (open > pos) {
      const text = source.slice(pos, open);
      target().push({ k: "text", v: text });
      step(text);
      pos = open;
    }
    const tagLine = line;
    const tagCol = col;
    const isRaw = source.startsWith("{{{", pos);
    const closeMarker = isRaw ? "}}}" : "}}";
    const close = source.indexOf(closeMarker, pos + (isRaw ? 3 : 2));
    if (close === -1) throw new TemplateError("UNCLOSED_TAG", "Unclosed template tag", tagLine, tagCol);

    const inner = source.slice(pos + (isRaw ? 3 : 2), close).trim();
    step(source.slice(pos, close + closeMarker.length));
    pos = close + closeMarker.length;

    if (isRaw) {
      if (!inner) throw new TemplateError("EMPTY_EXPRESSION", "Empty raw expression", tagLine, tagCol);
      if (!allowRaw) throw new TemplateError("RAW_NOT_ALLOWED", "Raw triple-brace interpolation is disabled", tagLine, tagCol);
      target().push({ k: "raw", path: inner, line: tagLine, col: tagCol });
    } else if (inner.startsWith("!")) {
      continue;
    } else if (inner === "else") {
      const top = stack[stack.length - 1];
      if (!top) throw new TemplateError("UNEXPECTED_TAG", "Unexpected {{else}} outside block", tagLine, tagCol);
      if (top.inElse) throw new TemplateError("DUPLICATE_ELSE", "Duplicate {{else}} in block", tagLine, tagCol);
      top.inElse = true;
    } else if (inner === "/if" || inner === "/each") {
      const expected = inner === "/if" ? "if" : "each";
      const top = stack.pop();
      if (!top) throw new TemplateError("UNEXPECTED_TAG", `Unexpected {{/${expected}}}`, tagLine, tagCol);
      if (top.k !== expected) throw new TemplateError("MISMATCHED_CLOSE", `Expected {{/${top.k}}} but got {{/${expected}}}`, tagLine, tagCol);
      target().push({ k: top.k, path: top.path, a: top.a, b: top.b, line: top.line, col: top.col });
    } else if (inner.startsWith("#if ") || inner.startsWith("#each ")) {
      const k = inner.startsWith("#if ") ? "if" : "each";
      const expr = inner.slice(k === "if" ? 4 : 6).trim();
      if (!expr) throw new TemplateError("EMPTY_EXPRESSION", `Empty #${k} expression`, tagLine, tagCol);
      stack.push({ k, path: expr, line: tagLine, col: tagCol, a: [], b: [], inElse: false });
    } else {
      if (!inner) throw new TemplateError("EMPTY_EXPRESSION", "Empty expression", tagLine, tagCol);
      target().push({ k: "var", path: inner, line: tagLine, col: tagCol });
    }
  }
  const unclosed = stack[stack.length - 1];
  if (unclosed) throw new TemplateError("UNCLOSED_BLOCK", `Unclosed {{#${unclosed.k}}} block`, unclosed.line, unclosed.col);
  return root;
}
