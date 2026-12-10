export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type QueryNode =
  | { readonly kind: "Term"; readonly value: string; readonly prefix: boolean }
  | { readonly kind: "Phrase"; readonly terms: readonly string[]; readonly prefix: boolean }
  | { readonly kind: "Near"; readonly terms: readonly QueryNode[]; readonly distance: number }
  | {
      readonly kind: "ColFilter";
      readonly columns: readonly string[];
      readonly negated: boolean;
      readonly expr: QueryNode;
    }
  | { readonly kind: "Not"; readonly left: QueryNode; readonly right: QueryNode }
  | { readonly kind: "And"; readonly left: QueryNode; readonly right: QueryNode }
  | { readonly kind: "Or"; readonly left: QueryNode; readonly right: QueryNode };

export type QueryErrorCode =
  | "EmptyQuery"
  | "UnterminatedString"
  | "EmptyPhrase"
  | "UnexpectedToken"
  | "UnclosedParen"
  | "UnclosedBrace"
  | "InvalidColumnFilter"
  | "InvalidNearDistance"
  | "NearRequiresTwoTerms"
  | "UnexpectedOperator";

export interface QueryError {
  readonly code: QueryErrorCode;
  readonly byteOffset: number;
}

type TokKind =
  | { readonly kind: "Word"; readonly value: string }
  | { readonly kind: "Phrase"; readonly value: string }
  | { readonly kind: "Star" }
  | { readonly kind: "Colon" }
  | { readonly kind: "Minus" }
  | { readonly kind: "LParen" }
  | { readonly kind: "RParen" }
  | { readonly kind: "LBrace" }
  | { readonly kind: "RBrace" }
  | { readonly kind: "Comma" }
  | { readonly kind: "And" }
  | { readonly kind: "Or" }
  | { readonly kind: "Not" }
  | { readonly kind: "Near" };

interface Token {
  readonly kind: TokKind;
  readonly byteOffset: number;
}

const WORD_RE = /^[\p{L}\p{N}_]$/u;
const WS_RE = /^\s$/u;

function utf8Len(ch: string): number {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return 0;
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

function isWordChar(ch: string): boolean {
  return WORD_RE.test(ch);
}

function isAsciiDigits(s: string): boolean {
  if (s.length === 0) return false;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

function tokenize(input: string): Result<{ readonly tokens: Token[]; readonly byteLen: number }, QueryError> {
  const chars = Array.from(input);
  const offsets: number[] = [];
  let bytePos = 0;
  for (const ch of chars) {
    offsets.push(bytePos);
    bytePos += utf8Len(ch);
  }
  const byteLen = bytePos;

  const tokens: Token[] = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    const pos = offsets[i] ?? byteLen;
    if (ch === undefined) break;

    if (WS_RE.test(ch)) {
      i += 1;
      continue;
    }

    switch (ch) {
      case "*":
        tokens.push({ kind: { kind: "Star" }, byteOffset: pos });
        i += 1;
        break;
      case ":":
        tokens.push({ kind: { kind: "Colon" }, byteOffset: pos });
        i += 1;
        break;
      case "-":
        tokens.push({ kind: { kind: "Minus" }, byteOffset: pos });
        i += 1;
        break;
      case "(":
        tokens.push({ kind: { kind: "LParen" }, byteOffset: pos });
        i += 1;
        break;
      case ")":
        tokens.push({ kind: { kind: "RParen" }, byteOffset: pos });
        i += 1;
        break;
      case "{":
        tokens.push({ kind: { kind: "LBrace" }, byteOffset: pos });
        i += 1;
        break;
      case "}":
        tokens.push({ kind: { kind: "RBrace" }, byteOffset: pos });
        i += 1;
        break;
      case ",":
        tokens.push({ kind: { kind: "Comma" }, byteOffset: pos });
        i += 1;
        break;
      case '"': {
        i += 1;
        let content = "";
        let closed = false;
        while (i < chars.length) {
          const cur = chars[i];
          i += 1;
          if (cur === '"') {
            if (chars[i] === '"') {
              content += '"';
              i += 1;
            } else {
              closed = true;
              break;
            }
          } else if (cur !== undefined) {
            content += cur;
          }
        }
        if (!closed) {
          return { ok: false, error: { code: "UnterminatedString", byteOffset: pos } };
        }
        tokens.push({ kind: { kind: "Phrase", value: content }, byteOffset: pos });
        break;
      }
      default: {
        if (isWordChar(ch)) {
          let word = ch;
          i += 1;
          while (i < chars.length) {
            const nextCh = chars[i];
            if (nextCh !== undefined && isWordChar(nextCh)) {
              word += nextCh;
              i += 1;
            } else {
              break;
            }
          }
          let kind: TokKind;
          if (word === "AND") kind = { kind: "And" };
          else if (word === "OR") kind = { kind: "Or" };
          else if (word === "NOT") kind = { kind: "Not" };
          else if (word === "NEAR") kind = { kind: "Near" };
          else kind = { kind: "Word", value: word };
          tokens.push({ kind, byteOffset: pos });
        } else {
          return { ok: false, error: { code: "UnexpectedToken", byteOffset: pos } };
        }
        break;
      }
    }
  }

  return { ok: true, value: { tokens, byteLen } };
}

export function parseQuery(input: string): Result<QueryNode, QueryError> {
  const lexRes = tokenize(input);
  if (!lexRes.ok) return lexRes;
  const { tokens, byteLen } = lexRes.value;
  if (tokens.length === 0) {
    return { ok: false, error: { code: "EmptyQuery", byteOffset: 0 } };
  }

  let pos = 0;

  function peek(offset = 0): Token | undefined {
    return tokens[pos + offset];
  }

  function advance(): Token | undefined {
    const tok = tokens[pos];
    if (tok !== undefined) pos += 1;
    return tok;
  }

  function curOffset(): number {
    return peek()?.byteOffset ?? byteLen;
  }

  function canStartPrimary(): boolean {
    const k = peek()?.kind.kind;
    return (
      k === "Word" ||
      k === "Phrase" ||
      k === "LParen" ||
      k === "LBrace" ||
      k === "Minus" ||
      k === "Near"
    );
  }

  function parseOr(): Result<QueryNode, QueryError> {
    const first = parseAnd();
    if (!first.ok) return first;
    let left = first.value;
    while (peek()?.kind.kind === "Or") {
      advance();
      const right = parseAnd();
      if (!right.ok) return right;
      left = { kind: "Or", left, right: right.value };
    }
    return { ok: true, value: left };
  }

  function parseAnd(): Result<QueryNode, QueryError> {
    const first = parseNot();
    if (!first.ok) return first;
    let left = first.value;
    for (;;) {
      if (peek()?.kind.kind === "And") {
        advance();
        const right = parseNot();
        if (!right.ok) return right;
        left = { kind: "And", left, right: right.value };
      } else if (canStartPrimary()) {
        const right = parseNot();
        if (!right.ok) return right;
        left = { kind: "And", left, right: right.value };
      } else {
        break;
      }
    }
    return { ok: true, value: left };
  }

  function parseNot(): Result<QueryNode, QueryError> {
    const first = parsePrimary();
    if (!first.ok) return first;
    let left = first.value;
    while (peek()?.kind.kind === "Not") {
      advance();
      const right = parsePrimary();
      if (!right.ok) return right;
      left = { kind: "Not", left, right: right.value };
    }
    return { ok: true, value: left };
  }

  function parseColFilter(negated: boolean): Result<QueryNode, QueryError> {
    const startOffset = curOffset();
    if (negated) advance(); // '-'
    const columns: string[] = [];
    const nextTok = peek();
    if (nextTok !== undefined && nextTok.kind.kind === "Word") {
      columns.push(nextTok.kind.value);
      advance();
    } else if (nextTok !== undefined && nextTok.kind.kind === "LBrace") {
      const bracePos = nextTok.byteOffset;
      advance(); // '{'
      let closed = false;
      while (peek() !== undefined) {
        const t = peek();
        if (t === undefined) break;
        if (t.kind.kind === "Word") {
          columns.push(t.kind.value);
          advance();
        } else if (t.kind.kind === "RBrace") {
          advance();
          closed = true;
          if (columns.length === 0) {
            return {
              ok: false,
              error: { code: "InvalidColumnFilter", byteOffset: bracePos },
            };
          }
          break;
        } else {
          return {
            ok: false,
            error: { code: "InvalidColumnFilter", byteOffset: t.byteOffset },
          };
        }
      }
      if (!closed) {
        return {
          ok: false,
          error: { code: "UnclosedBrace", byteOffset: bracePos },
        };
      }
    } else {
      return {
        ok: false,
        error: { code: "InvalidColumnFilter", byteOffset: startOffset },
      };
    }

    if (peek()?.kind.kind !== "Colon") {
      return {
        ok: false,
        error: { code: "InvalidColumnFilter", byteOffset: curOffset() },
      };
    }
    advance(); // ':'
    const expr = parsePrimary();
    if (!expr.ok) return expr;
    return {
      ok: true,
      value: { kind: "ColFilter", columns, negated, expr: expr.value },
    };
  }

  function parseNear(): Result<QueryNode, QueryError> {
    const nearTok = advance();
    const nearOffset = nearTok?.byteOffset ?? byteLen;
    if (peek()?.kind.kind !== "LParen") {
      return {
        ok: false,
        error: { code: "UnexpectedToken", byteOffset: curOffset() },
      };
    }
    const openPos = curOffset();
    advance(); // '('

    const terms: QueryNode[] = [];
    while (peek() !== undefined) {
      const tok = peek();
      if (tok === undefined) break;
      if (tok.kind.kind === "Word") {
        const value = tok.kind.value;
        advance();
        let prefix = false;
        if (peek()?.kind.kind === "Star") {
          advance();
          prefix = true;
        }
        terms.push({ kind: "Term", value, prefix });
      } else if (tok.kind.kind === "Phrase") {
        const phrasePos = tok.byteOffset;
        const raw = tok.kind.value;
        advance();
        const parts = raw.trim().length === 0 ? [] : raw.trim().split(/\s+/);
        if (parts.length === 0) {
          return { ok: false, error: { code: "EmptyPhrase", byteOffset: phrasePos } };
        }
        let prefix = false;
        if (peek()?.kind.kind === "Star") {
          advance();
          prefix = true;
        }
        terms.push({ kind: "Phrase", terms: parts, prefix });
      } else if (tok.kind.kind === "Comma" || tok.kind.kind === "RParen") {
        break;
      } else {
        return {
          ok: false,
          error: { code: "UnexpectedToken", byteOffset: tok.byteOffset },
        };
      }
    }

    let distance = 10;
    if (peek()?.kind.kind === "Comma") {
      advance(); // ','
      const distTok = peek();
      if (
        distTok === undefined ||
        distTok.kind.kind !== "Word" ||
        !isAsciiDigits(distTok.kind.value)
      ) {
        return {
          ok: false,
          error: {
            code: "InvalidNearDistance",
            byteOffset: distTok?.byteOffset ?? byteLen,
          },
        };
      }
      const parsed = BigInt(distTok.kind.value);
      if (parsed > 4294967295n) {
        return {
          ok: false,
          error: { code: "InvalidNearDistance", byteOffset: distTok.byteOffset },
        };
      }
      distance = Number(parsed);
      advance();
    }

    if (peek()?.kind.kind !== "RParen") {
      return {
        ok: false,
        error: { code: "UnclosedParen", byteOffset: openPos },
      };
    }
    advance(); // ')'

    if (terms.length < 2) {
      return {
        ok: false,
        error: { code: "NearRequiresTwoTerms", byteOffset: nearOffset },
      };
    }

    return { ok: true, value: { kind: "Near", terms, distance } };
  }

  function parsePrimary(): Result<QueryNode, QueryError> {
    const tok = peek();
    if (tok === undefined) {
      return {
        ok: false,
        error: { code: "UnexpectedToken", byteOffset: byteLen },
      };
    }
    switch (tok.kind.kind) {
      case "And":
      case "Or":
      case "Not":
        return {
          ok: false,
          error: { code: "UnexpectedOperator", byteOffset: tok.byteOffset },
        };
      case "LParen": {
        const openPos = tok.byteOffset;
        advance();
        const inner = parseOr();
        if (!inner.ok) return inner;
        if (peek()?.kind.kind !== "RParen") {
          return {
            ok: false,
            error: { code: "UnclosedParen", byteOffset: openPos },
          };
        }
        advance();
        return inner;
      }
      case "Near":
        return parseNear();
      case "Minus":
        return parseColFilter(true);
      case "LBrace":
        return parseColFilter(false);
      case "Word": {
        const word = tok.kind.value;
        if (peek(1)?.kind.kind === "Colon") {
          advance(); // word
          advance(); // ':'
          const expr = parsePrimary();
          if (!expr.ok) return expr;
          return {
            ok: true,
            value: {
              kind: "ColFilter",
              columns: [word],
              negated: false,
              expr: expr.value,
            },
          };
        }
        advance();
        let prefix = false;
        if (peek()?.kind.kind === "Star") {
          advance();
          prefix = true;
        }
        return { ok: true, value: { kind: "Term", value: word, prefix } };
      }
      case "Phrase": {
        const phrasePos = tok.byteOffset;
        const raw = tok.kind.value;
        advance();
        const parts = raw.trim().length === 0 ? [] : raw.trim().split(/\s+/);
        if (parts.length === 0) {
          return { ok: false, error: { code: "EmptyPhrase", byteOffset: phrasePos } };
        }
        let prefix = false;
        if (peek()?.kind.kind === "Star") {
          advance();
          prefix = true;
        }
        return { ok: true, value: { kind: "Phrase", terms: parts, prefix } };
      }
      default:
        return {
          ok: false,
          error: { code: "UnexpectedToken", byteOffset: tok.byteOffset },
        };
    }
  }

  const root = parseOr();
  if (!root.ok) return root;
  const extra = peek();
  if (extra !== undefined) {
    return {
      ok: false,
      error: { code: "UnexpectedToken", byteOffset: extra.byteOffset },
    };
  }
  return root;
}

export function formatQuery(node: QueryNode): string {
  switch (node.kind) {
    case "Term":
      return node.prefix ? `prefix(${node.value}*)` : `term(${node.value})`;
    case "Phrase": {
      const joined = node.terms.join(" ");
      return node.prefix ? `phrase_prefix("${joined}"*)` : `phrase("${joined}")`;
    }
    case "Near":
      return `near(${node.distance}, ${node.terms.map(formatQuery).join(", ")})`;
    case "ColFilter": {
      const neg = node.negated ? "-" : "";
      const cols =
        node.columns.length === 1
          ? (node.columns[0] ?? "")
          : `{${node.columns.join(" ")}}`;
      return `col(${neg}${cols}: ${formatQuery(node.expr)})`;
    }
    case "Not":
      return `(not ${formatQuery(node.left)} ${formatQuery(node.right)})`;
    case "And":
      return `(and ${formatQuery(node.left)} ${formatQuery(node.right)})`;
    case "Or":
      return `(or ${formatQuery(node.left)} ${formatQuery(node.right)})`;
  }
}
