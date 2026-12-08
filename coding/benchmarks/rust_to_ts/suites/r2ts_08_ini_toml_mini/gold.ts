export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type TomlTable = ReadonlyMap<string, TomlValue>;

export type TomlValue =
  | { readonly kind: "Str"; readonly value: string }
  | { readonly kind: "Int"; readonly value: bigint }
  | { readonly kind: "Bool"; readonly value: boolean }
  | { readonly kind: "Array"; readonly value: readonly TomlValue[] }
  | { readonly kind: "Table"; readonly value: TomlTable };

export type TomlErrorCode =
  | "DuplicateKey"
  | "DuplicateTable"
  | "TypeConflict"
  | "UnterminatedString"
  | "InvalidEscape"
  | "InvalidNumber"
  | "NumberOverflow"
  | "UnexpectedToken"
  | "InvalidKey"
  | "TrailingCommaInInlineTable"
  | "NewlineInInlineTable";

export interface TomlError {
  readonly code: TomlErrorCode;
  readonly line: number;
}

interface TableNode {
  readonly entries: Map<string, NodeValue>;
  explicit: boolean;
  readonly inline: boolean;
}

type NodeValue =
  | { readonly kind: "Str"; readonly value: string }
  | { readonly kind: "Int"; readonly value: bigint }
  | { readonly kind: "Bool"; readonly value: boolean }
  | { readonly kind: "Array"; readonly value: readonly TomlValue[] }
  | { readonly kind: "Table"; readonly value: TableNode };

const I64_MIN = -9223372036854775808n;
const I64_MAX = 9223372036854775807n;

function cmpUtf8Key(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca !== cb) return ca - cb;
  }
  return a.length - b.length;
}

function tableNodeToToml(node: TableNode): Map<string, TomlValue> {
  const keys = Array.from(node.entries.keys()).sort(cmpUtf8Key);
  const out = new Map<string, TomlValue>();
  for (const k of keys) {
    const v = node.entries.get(k);
    if (v === undefined) continue;
    if (v.kind === "Table") {
      out.set(k, { kind: "Table", value: tableNodeToToml(v.value) });
    } else {
      out.set(k, v);
    }
  }
  return out;
}

function isBareKeyChar(ch: number): boolean {
  return (
    (ch >= 48 && ch <= 57) ||
    (ch >= 65 && ch <= 90) ||
    (ch >= 97 && ch <= 122) ||
    ch === 95 ||
    ch === 45
  );
}

function isHexDigit(ch: number): boolean {
  return (
    (ch >= 48 && ch <= 57) ||
    (ch >= 65 && ch <= 70) ||
    (ch >= 97 && ch <= 102)
  );
}

function isDigit(ch: number): boolean {
  return ch >= 48 && ch <= 57;
}

function isIntChar(ch: number): boolean {
  return isBareKeyChar(ch) || ch === 43;
}

function createTableNode(explicit: boolean, inline: boolean): TableNode {
  return { entries: new Map(), explicit, inline };
}

function ensureTable(
  root: TableNode,
  path: readonly string[],
  line: number,
  markExplicit: boolean,
): Result<TableNode, TomlError> {
  let cur = root;
  for (let idx = 0; idx < path.length; idx += 1) {
    const seg = path[idx];
    if (seg === undefined) continue;
    const isLast = idx + 1 === path.length;
    const existing = cur.entries.get(seg);
    if (existing === undefined) {
      const created = createTableNode(isLast && markExplicit, false);
      cur.entries.set(seg, { kind: "Table", value: created });
      cur = created;
    } else if (existing.kind === "Table") {
      if (existing.value.inline) {
        return { ok: false, error: { code: "TypeConflict", line } };
      }
      if (isLast && markExplicit) {
        if (existing.value.explicit) {
          return { ok: false, error: { code: "DuplicateTable", line } };
        }
        existing.value.explicit = true;
      }
      cur = existing.value;
    } else {
      return { ok: false, error: { code: "TypeConflict", line } };
    }
  }
  return { ok: true, value: cur };
}

function insertPath(
  table: TableNode,
  path: readonly string[],
  value: NodeValue,
  line: number,
): Result<null, TomlError> {
  let target = table;
  if (path.length > 1) {
    const res = ensureTable(table, path.slice(0, -1), line, false);
    if (!res.ok) return res;
    target = res.value;
  }
  const leaf = path[path.length - 1];
  if (leaf === undefined) {
    return { ok: false, error: { code: "InvalidKey", line } };
  }
  if (target.entries.has(leaf)) {
    return { ok: false, error: { code: "DuplicateKey", line } };
  }
  target.entries.set(leaf, value);
  return { ok: true, value: null };
}

export function parseToml(input: string): Result<TomlTable, TomlError> {
  let pos = 0;
  let line = 1;

  function err(code: TomlErrorCode, errLine = line): Result<never, TomlError> {
    return { ok: false, error: { code, line: errLine } };
  }

  function peek(): string | undefined {
    return pos < input.length ? input[pos] : undefined;
  }

  function advance(): string | undefined {
    if (pos >= input.length) return undefined;
    const ch = input[pos];
    pos += 1;
    if (ch === "\n") line += 1;
    return ch;
  }

  function skipWs(): void {
    while (pos < input.length) {
      const ch = input[pos];
      if (ch === " " || ch === "\t") {
        pos += 1;
      } else {
        break;
      }
    }
  }

  function skipWsAndComments(allowNewlines: boolean): void {
    for (;;) {
      skipWs();
      if (peek() === "#") {
        while (pos < input.length && input[pos] !== "\n") {
          pos += 1;
        }
      }
      if (allowNewlines) {
        if (peek() === "\r") {
          pos += 1;
          if (peek() === "\n") advance();
          continue;
        }
        if (peek() === "\n") {
          advance();
          continue;
        }
      }
      break;
    }
  }

  function expectEolOrEof(): Result<null, TomlError> {
    skipWs();
    if (peek() === "#") {
      while (pos < input.length && input[pos] !== "\n") {
        pos += 1;
      }
    }
    const ch = peek();
    if (ch === undefined) return { ok: true, value: null };
    if (ch === "\n") {
      advance();
      return { ok: true, value: null };
    }
    if (ch === "\r") {
      pos += 1;
      if (peek() === "\n") advance();
      return { ok: true, value: null };
    }
    return err("UnexpectedToken");
  }

  function parseBasicString(): Result<string, TomlError> {
    const startLine = line;
    pos += 1; // opening '"'
    let out = "";
    while (pos < input.length) {
      const ch = input[pos];
      if (ch === undefined) break;
      if (ch === '"') {
        pos += 1;
        return { ok: true, value: out };
      }
      if (ch === "\n" || ch === "\r") {
        return err("UnterminatedString", startLine);
      }
      if (ch === "\\") {
        pos += 1;
        const esc = input[pos];
        if (esc === undefined) return err("UnterminatedString", startLine);
        pos += 1;
        switch (esc) {
          case "b":
            out += "\u0008";
            break;
          case "t":
            out += "\t";
            break;
          case "n":
            out += "\n";
            break;
          case "f":
            out += "\u000C";
            break;
          case "r":
            out += "\r";
            break;
          case '"':
            out += '"';
            break;
          case "\\":
            out += "\\";
            break;
          case "u": {
            const hex = input.slice(pos, pos + 4);
            if (hex.length !== 4) return err("InvalidEscape");
            for (let i = 0; i < 4; i += 1) {
              if (!isHexDigit(hex.charCodeAt(i))) return err("InvalidEscape");
            }
            const cp = Number.parseInt(hex, 16);
            if (cp >= 0xd800 && cp <= 0xdfff) return err("InvalidEscape");
            out += String.fromCodePoint(cp);
            pos += 4;
            break;
          }
          default:
            return err("InvalidEscape");
        }
      } else {
        out += ch;
        pos += 1;
      }
    }
    return err("UnterminatedString", startLine);
  }

  function parseLiteralString(): Result<string, TomlError> {
    const startLine = line;
    pos += 1; // opening '\''
    const start = pos;
    while (pos < input.length) {
      const ch = input[pos];
      if (ch === "'") {
        const s = input.slice(start, pos);
        pos += 1;
        return { ok: true, value: s };
      }
      if (ch === "\n" || ch === "\r") {
        return err("UnterminatedString", startLine);
      }
      pos += 1;
    }
    return err("UnterminatedString", startLine);
  }

  function parseKeySegment(): Result<string, TomlError> {
    skipWs();
    const ch = peek();
    if (ch === '"') return parseBasicString();
    if (ch === "'") return parseLiteralString();
    if (ch !== undefined && isBareKeyChar(ch.charCodeAt(0))) {
      const start = pos;
      while (pos < input.length && isBareKeyChar(input.charCodeAt(pos))) {
        pos += 1;
      }
      return { ok: true, value: input.slice(start, pos) };
    }
    return err("InvalidKey");
  }

  function parseKeyPath(): Result<string[], TomlError> {
    const first = parseKeySegment();
    if (!first.ok) return first;
    const path = [first.value];
    for (;;) {
      skipWs();
      if (peek() === ".") {
        pos += 1;
        const seg = parseKeySegment();
        if (!seg.ok) return seg;
        path.push(seg.value);
      } else {
        break;
      }
    }
    return { ok: true, value: path };
  }

  function parseIntValue(): Result<bigint, TomlError> {
    const start = pos;
    while (pos < input.length && isIntChar(input.charCodeAt(pos))) {
      pos += 1;
    }
    const raw = input.slice(start, pos);
    if (raw.length === 0) return err("InvalidNumber");

    if (raw.startsWith("0x")) {
      const hex = raw.slice(2);
      if (
        hex.length === 0 ||
        hex.startsWith("_") ||
        hex.endsWith("_") ||
        hex.includes("__")
      ) {
        return err("InvalidNumber");
      }
      const cleaned = hex.replaceAll("_", "");
      if (cleaned.length === 0) return err("InvalidNumber");
      for (let i = 0; i < cleaned.length; i += 1) {
        if (!isHexDigit(cleaned.charCodeAt(i))) return err("InvalidNumber");
      }
      const val = BigInt(`0x${cleaned}`);
      if (val > I64_MAX) return err("NumberOverflow");
      return { ok: true, value: val };
    }

    let neg = false;
    let digits = raw;
    if (raw.startsWith("+")) {
      digits = raw.slice(1);
    } else if (raw.startsWith("-")) {
      neg = true;
      digits = raw.slice(1);
    }

    if (
      digits.length === 0 ||
      digits.startsWith("_") ||
      digits.endsWith("_") ||
      digits.includes("__")
    ) {
      return err("InvalidNumber");
    }
    const cleaned = digits.replaceAll("_", "");
    if (cleaned.length === 0) return err("InvalidNumber");
    for (let i = 0; i < cleaned.length; i += 1) {
      if (!isDigit(cleaned.charCodeAt(i))) return err("InvalidNumber");
    }
    if (cleaned.length > 1 && cleaned.startsWith("0")) {
      return err("InvalidNumber");
    }
    const abs = BigInt(cleaned);
    const val = neg ? -abs : abs;
    if (val < I64_MIN || val > I64_MAX) {
      return err("NumberOverflow");
    }
    return { ok: true, value: val };
  }

  function parseArray(): Result<TomlValue[], TomlError> {
    pos += 1; // '['
    const items: TomlValue[] = [];
    for (;;) {
      skipWsAndComments(true);
      if (peek() === "]") {
        pos += 1;
        return { ok: true, value: items };
      }
      const valRes = parseValue();
      if (!valRes.ok) return valRes;
      const v = valRes.value;
      if (v.kind === "Table") {
        items.push({ kind: "Table", value: tableNodeToToml(v.value) });
      } else {
        items.push(v);
      }
      skipWsAndComments(true);
      const next = peek();
      if (next === ",") {
        pos += 1;
      } else if (next === "]") {
        pos += 1;
        return { ok: true, value: items };
      } else {
        return err("UnexpectedToken");
      }
    }
  }

  function parseInlineTable(): Result<TableNode, TomlError> {
    pos += 1; // '{'
    const table = createTableNode(true, true);
    skipWs();
    if (peek() === "}") {
      pos += 1;
      return { ok: true, value: table };
    }
    for (;;) {
      skipWs();
      const ch = peek();
      if (ch === "\n" || ch === "\r") {
        return err("NewlineInInlineTable");
      }
      const pathRes = parseKeyPath();
      if (!pathRes.ok) return pathRes;
      skipWs();
      if (peek() !== "=") return err("UnexpectedToken");
      pos += 1;
      const valRes = parseValue();
      if (!valRes.ok) return valRes;
      const ins = insertPath(table, pathRes.value, valRes.value, line);
      if (!ins.ok) return ins;
      skipWs();
      const next = peek();
      if (next === ",") {
        pos += 1;
        skipWs();
        if (peek() === "}") return err("TrailingCommaInInlineTable");
        if (peek() === "\n" || peek() === "\r") return err("NewlineInInlineTable");
      } else if (next === "}") {
        pos += 1;
        return { ok: true, value: table };
      } else if (next === "\n" || next === "\r") {
        return err("NewlineInInlineTable");
      } else {
        return err("UnexpectedToken");
      }
    }
  }

  function parseValue(): Result<NodeValue, TomlError> {
    skipWs();
    const ch = peek();
    if (ch === '"') {
      const s = parseBasicString();
      return s.ok ? { ok: true, value: { kind: "Str", value: s.value } } : s;
    }
    if (ch === "'") {
      const s = parseLiteralString();
      return s.ok ? { ok: true, value: { kind: "Str", value: s.value } } : s;
    }
    if (ch === "[") {
      const a = parseArray();
      return a.ok ? { ok: true, value: { kind: "Array", value: a.value } } : a;
    }
    if (ch === "{") {
      const t = parseInlineTable();
      return t.ok ? { ok: true, value: { kind: "Table", value: t.value } } : t;
    }
    if (input.startsWith("true", pos)) {
      pos += 4;
      return { ok: true, value: { kind: "Bool", value: true } };
    }
    if (input.startsWith("false", pos)) {
      pos += 5;
      return { ok: true, value: { kind: "Bool", value: false } };
    }
    if (
      ch !== undefined &&
      (ch === "+" || ch === "-" || isDigit(ch.charCodeAt(0)))
    ) {
      const n = parseIntValue();
      return n.ok ? { ok: true, value: { kind: "Int", value: n.value } } : n;
    }
    return err("UnexpectedToken");
  }

  const root = createTableNode(true, false);
  let currentTablePath: string[] = [];

  for (;;) {
    skipWsAndComments(true);
    const ch = peek();
    if (ch === undefined) break;
    if (ch === "[") {
      const headerLine = line;
      pos += 1;
      const pathRes = parseKeyPath();
      if (!pathRes.ok) return pathRes;
      skipWs();
      if (peek() !== "]") return err("UnexpectedToken");
      pos += 1;
      const eol = expectEolOrEof();
      if (!eol.ok) return eol;
      const ensured = ensureTable(root, pathRes.value, headerLine, true);
      if (!ensured.ok) return ensured;
      currentTablePath = pathRes.value;
    } else {
      const keyLine = line;
      const pathRes = parseKeyPath();
      if (!pathRes.ok) return pathRes;
      skipWs();
      if (peek() !== "=") return err("UnexpectedToken");
      pos += 1;
      const valRes = parseValue();
      if (!valRes.ok) return valRes;
      const eol = expectEolOrEof();
      if (!eol.ok) return eol;
      const active = ensureTable(root, currentTablePath, keyLine, false);
      if (!active.ok) return active;
      const ins = insertPath(active.value, pathRes.value, valRes.value, keyLine);
      if (!ins.ok) return ins;
    }
  }

  return { ok: true, value: tableNodeToToml(root) };
}
