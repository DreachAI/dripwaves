export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type GlobError =
  | "EmptyPattern"
  | "UnclosedCharClass"
  | "EmptyCharClass"
  | "InvalidRange"
  | "TrailingEscape";

export type Token =
  | { readonly kind: "Literal"; readonly char: string }
  | { readonly kind: "AnyChar" }
  | { readonly kind: "Star" }
  | { readonly kind: "DoubleStar" }
  | { readonly kind: "DoubleStarSlash" }
  | {
      readonly kind: "CharClass";
      readonly negated: boolean;
      readonly ranges: readonly (readonly [string, string])[];
    };

export interface GlobPattern {
  readonly raw: string;
  readonly negated: boolean;
  readonly dirOnly: boolean;
  readonly anchored: boolean;
  readonly tokens: readonly Token[];
}

export interface IgnoreRules {
  readonly rules: readonly GlobPattern[];
}

function endsWithUnescapedSlash(chars: readonly string[]): boolean {
  if (chars.length === 0 || chars[chars.length - 1] !== "/") {
    return false;
  }
  let backslashes = 0;
  for (let i = chars.length - 2; i >= 0; i -= 1) {
    if (chars[i] === "\\") {
      backslashes += 1;
    } else {
      break;
    }
  }
  return backslashes % 2 === 0;
}

function containsUnescapedSlash(chars: readonly string[]): boolean {
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === "\\") {
      i += 2;
      continue;
    }
    if (chars[i] === "/") {
      return true;
    }
    i += 1;
  }
  return false;
}

function codePoint(ch: string): number {
  const cp = ch.codePointAt(0);
  return cp === undefined ? 0 : cp;
}

export function compilePattern(raw: string): Result<GlobPattern, GlobError> {
  if (raw.length === 0) {
    return { ok: false, error: "EmptyPattern" };
  }
  const chars = Array.from(raw);
  let negated = false;
  if (chars[0] === "!") {
    negated = true;
    chars.shift();
  }
  if (chars.length === 0) {
    return { ok: false, error: "EmptyPattern" };
  }

  let dirOnly = false;
  if (endsWithUnescapedSlash(chars)) {
    dirOnly = true;
    chars.pop();
  }
  if (chars.length === 0) {
    return { ok: false, error: "EmptyPattern" };
  }

  const anchored = containsUnescapedSlash(chars);
  if (chars[0] === "/") {
    chars.shift();
  }
  if (chars.length === 0) {
    return { ok: false, error: "EmptyPattern" };
  }

  const tokens: Token[] = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (ch === undefined) break;
    if (ch === "\\") {
      const next = chars[i + 1];
      if (next === undefined) {
        return { ok: false, error: "TrailingEscape" };
      }
      tokens.push({ kind: "Literal", char: next });
      i += 2;
    } else if (ch === "?") {
      tokens.push({ kind: "AnyChar" });
      i += 1;
    } else if (ch === "*") {
      if (chars[i + 1] === "*") {
        while (chars[i + 1] === "*") {
          i += 1;
        }
        if (chars[i + 1] === "/") {
          tokens.push({ kind: "DoubleStarSlash" });
          i += 2;
        } else {
          tokens.push({ kind: "DoubleStar" });
          i += 1;
        }
      } else {
        tokens.push({ kind: "Star" });
        i += 1;
      }
    } else if (ch === "[") {
      i += 1;
      if (i >= chars.length) {
        return { ok: false, error: "UnclosedCharClass" };
      }
      let clsNegated = false;
      if (chars[i] === "!" || chars[i] === "^") {
        clsNegated = true;
        i += 1;
      }
      const ranges: Array<readonly [string, string]> = [];
      let closed = false;
      while (i < chars.length) {
        const cur = chars[i];
        if (cur === undefined) break;
        if (cur === "]") {
          closed = true;
          i += 1;
          break;
        }
        let start: string;
        if (cur === "\\") {
          const esc = chars[i + 1];
          if (esc === undefined) {
            return { ok: false, error: "TrailingEscape" };
          }
          start = esc;
          i += 2;
        } else {
          start = cur;
          i += 1;
        }
        if (chars[i] === "-" && chars[i + 1] !== undefined && chars[i + 1] !== "]") {
          i += 1;
          const endCur = chars[i];
          if (endCur === undefined) {
            return { ok: false, error: "UnclosedCharClass" };
          }
          let end: string;
          if (endCur === "\\") {
            const esc = chars[i + 1];
            if (esc === undefined) {
              return { ok: false, error: "TrailingEscape" };
            }
            end = esc;
            i += 2;
          } else {
            end = endCur;
            i += 1;
          }
          if (codePoint(start) > codePoint(end)) {
            return { ok: false, error: "InvalidRange" };
          }
          ranges.push([start, end]);
        } else {
          ranges.push([start, start]);
        }
      }
      if (!closed) {
        return { ok: false, error: "UnclosedCharClass" };
      }
      if (ranges.length === 0) {
        return { ok: false, error: "EmptyCharClass" };
      }
      tokens.push({ kind: "CharClass", negated: clsNegated, ranges });
    } else {
      tokens.push({ kind: "Literal", char: ch });
      i += 1;
    }
  }

  return {
    ok: true,
    value: { raw, negated, dirOnly, anchored, tokens },
  };
}

function matchTokens(tokens: readonly Token[], text: readonly string[]): boolean {
  const m = tokens.length;
  const n = text.length;
  const nextSlash: Array<number | null> = Array.from({ length: n + 1 }, () => null);
  let lastSlash: number | null = null;
  for (let i = n - 1; i >= 0; i -= 1) {
    if (text[i] === "/") {
      lastSlash = i;
    }
    nextSlash[i] = lastSlash;
  }

  const dp: boolean[][] = Array.from({ length: m + 1 }, () =>
    Array.from({ length: n + 1 }, () => false),
  );
  const lastRow = dp[m];
  if (lastRow !== undefined) {
    lastRow[n] = true;
  }

  for (let ti = m - 1; ti >= 0; ti -= 1) {
    const tok = tokens[ti];
    const row = dp[ti];
    const nextRow = dp[ti + 1];
    if (tok === undefined || row === undefined || nextRow === undefined) continue;

    for (let si = n; si >= 0; si -= 1) {
      const ch = si < n ? text[si] : undefined;
      let matched = false;
      switch (tok.kind) {
        case "Literal":
          matched = ch !== undefined && ch === tok.char && nextRow[si + 1] === true;
          break;
        case "AnyChar":
          matched = ch !== undefined && ch !== "/" && nextRow[si + 1] === true;
          break;
        case "Star":
          matched =
            nextRow[si] === true || (ch !== undefined && ch !== "/" && row[si + 1] === true);
          break;
        case "DoubleStar":
          matched = nextRow[si] === true || (ch !== undefined && row[si + 1] === true);
          break;
        case "DoubleStarSlash": {
          matched = nextRow[si] === true;
          if (!matched) {
            const slashIdx = nextSlash[si] ?? null;
            if (slashIdx !== null) {
              matched = row[slashIdx + 1] === true;
            }
          }
          break;
        }
        case "CharClass":
          if (ch !== undefined && ch !== "/") {
            const cp = codePoint(ch);
            const inRange = tok.ranges.some(
              ([a, b]) => cp >= codePoint(a) && cp <= codePoint(b),
            );
            const ok = tok.negated ? !inRange : inRange;
            matched = ok && nextRow[si + 1] === true;
          }
          break;
      }
      row[si] = matched;
    }
  }
  const firstRow = dp[0];
  return firstRow !== undefined && firstRow[0] === true;
}

function normalizePath(path: string): string {
  let start = 0;
  let end = path.length;
  while (start < end && path.charCodeAt(start) === 47) start += 1;
  while (end > start && path.charCodeAt(end - 1) === 47) end -= 1;
  return path.slice(start, end);
}

export function matchGlob(pattern: GlobPattern, path: string, isDir = false): boolean {
  if (pattern.dirOnly && !isDir) {
    return false;
  }
  const norm = normalizePath(path);
  if (norm.length === 0) {
    return false;
  }
  const fullChars = Array.from(norm);
  if (pattern.anchored) {
    return matchTokens(pattern.tokens, fullChars);
  }
  if (matchTokens(pattern.tokens, fullChars)) {
    return true;
  }
  const slashIdx = norm.lastIndexOf("/");
  const base = slashIdx === -1 ? norm : norm.slice(slashIdx + 1);
  return matchTokens(pattern.tokens, Array.from(base));
}

function stripUnescapedTrailingSpaces(line: string): string {
  const chars = Array.from(line);
  let end = chars.length;
  while (end > 0 && chars[end - 1] === " ") {
    let bs = 0;
    for (let idx = end - 2; idx >= 0; idx -= 1) {
      if (chars[idx] === "\\") {
        bs += 1;
      } else {
        break;
      }
    }
    if (bs % 2 === 1) {
      break;
    }
    end -= 1;
  }
  return chars.slice(0, end).join("");
}

export function parseIgnoreRules(source: string): Result<IgnoreRules, GlobError> {
  const rules: GlobPattern[] = [];
  const lines = source.split("\n");
  for (const rawLine of lines) {
    const noCr = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const stripped = stripUnescapedTrailingSpaces(noCr);
    if (stripped.length === 0 || stripped.startsWith("#")) {
      continue;
    }
    const compiled = compilePattern(stripped);
    if (!compiled.ok) return compiled;
    rules.push(compiled.value);
  }
  return { ok: true, value: { rules } };
}

export function isIgnored(rules: IgnoreRules, path: string, isDir = false): boolean {
  let ignored = false;
  for (const rule of rules.rules) {
    if (matchGlob(rule, path, isDir)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}
