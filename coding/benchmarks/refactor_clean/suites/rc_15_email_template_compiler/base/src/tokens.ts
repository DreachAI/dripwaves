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

export type TokenKind = "text" | "var" | "raw" | "if" | "each" | "else" | "end_if" | "end_each";
export interface TemplateToken { readonly kind: TokenKind; readonly value: string; readonly line: number; readonly column: number }

export class TemplateTokenizer {
  public tokenize(source: string): readonly TemplateToken[] {
    const tokens: TemplateToken[] = [];
    let pos = 0;
    let line = 1;
    let col = 1;
    const advance = (slice: string): void => {
      for (let i = 0; i < slice.length; i += 1) {
        if (slice[i] === "\n") { line += 1; col = 1; } else { col += 1; }
      }
    };
    while (pos < source.length) {
      const openIdx = source.indexOf("{{", pos);
      if (openIdx === -1) {
        const tail = source.slice(pos);
        if (tail.length > 0) tokens.push({ kind: "text", value: tail, line, column: col });
        break;
      }
      if (openIdx > pos) {
        const text = source.slice(pos, openIdx);
        tokens.push({ kind: "text", value: text, line, column: col });
        advance(text);
        pos = openIdx;
      }
      const tagLine = line;
      const tagCol = col;
      const isRaw = source.startsWith("{{{", pos);
      const closeMarker = isRaw ? "}}}" : "}}";
      const openLen = isRaw ? 3 : 2;
      const closeIdx = source.indexOf(closeMarker, pos + openLen);
      if (closeIdx === -1) throw new TemplateError("UNCLOSED_TAG", "Unclosed template tag", tagLine, tagCol);
      const inner = source.slice(pos + openLen, closeIdx).trim();
      advance(source.slice(pos, closeIdx + closeMarker.length));
      pos = closeIdx + closeMarker.length;

      if (isRaw) {
        if (inner.length === 0) throw new TemplateError("EMPTY_EXPRESSION", "Empty raw expression", tagLine, tagCol);
        tokens.push({ kind: "raw", value: inner, line: tagLine, column: tagCol });
      } else if (inner.startsWith("!")) {
        continue;
      } else if (inner === "else") {
        tokens.push({ kind: "else", value: "", line: tagLine, column: tagCol });
      } else if (inner === "/if") {
        tokens.push({ kind: "end_if", value: "", line: tagLine, column: tagCol });
      } else if (inner === "/each") {
        tokens.push({ kind: "end_each", value: "", line: tagLine, column: tagCol });
      } else if (inner.startsWith("#if ")) {
        const expr = inner.slice(4).trim();
        if (expr.length === 0) throw new TemplateError("EMPTY_EXPRESSION", "Empty #if expression", tagLine, tagCol);
        tokens.push({ kind: "if", value: expr, line: tagLine, column: tagCol });
      } else if (inner.startsWith("#each ")) {
        const expr = inner.slice(6).trim();
        if (expr.length === 0) throw new TemplateError("EMPTY_EXPRESSION", "Empty #each expression", tagLine, tagCol);
        tokens.push({ kind: "each", value: expr, line: tagLine, column: tagCol });
      } else {
        if (inner.length === 0) throw new TemplateError("EMPTY_EXPRESSION", "Empty expression", tagLine, tagCol);
        tokens.push({ kind: "var", value: inner, line: tagLine, column: tagCol });
      }
    }
    return tokens;
  }
}
