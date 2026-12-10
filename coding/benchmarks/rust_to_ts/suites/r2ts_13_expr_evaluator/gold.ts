export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type Value =
  | { readonly kind: "Null" }
  | { readonly kind: "Bool"; readonly value: boolean }
  | { readonly kind: "Int"; readonly value: bigint }
  | { readonly kind: "Str"; readonly value: string };

export type EvalError =
  | "LexError"
  | "ParseError"
  | "UnknownIdent"
  | "UnknownFunction"
  | "ArityMismatch"
  | "TypeError"
  | "DivByZero"
  | "IntOverflow"
  | "IndexOutOfBounds";

export type CustomFn = (args: readonly Value[]) => Result<Value, EvalError>;

export interface EvalEnv {
  readonly vars?: ReadonlyMap<string, Value>;
  readonly fns?: ReadonlyMap<string, CustomFn>;
}

const I64_MIN = -9223372036854775808n;
const I64_MAX = 9223372036854775807n;
const U64_MAX = 18446744073709551615n;

type Token =
  | { readonly kind: "Null" }
  | { readonly kind: "Bool"; readonly value: boolean }
  | { readonly kind: "Int"; readonly value: bigint }
  | { readonly kind: "Str"; readonly value: string }
  | { readonly kind: "Ident"; readonly value: string }
  | {
      readonly kind:
        | "Plus"
        | "Minus"
        | "Star"
        | "Slash"
        | "Percent"
        | "Bang"
        | "EqEq"
        | "NotEq"
        | "Lt"
        | "Lte"
        | "Gt"
        | "Gte"
        | "AndAnd"
        | "OrOr"
        | "NullCoal"
        | "LParen"
        | "RParen"
        | "Comma";
    };

function isDigit(ch: number): boolean {
  return ch >= 48 && ch <= 57;
}

function isIdentStart(ch: number): boolean {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 95;
}

function isIdentCont(ch: number): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

function isWs(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13;
}

function tokenize(input: string): Result<Token[], EvalError> {
  const tokens: Token[] = [];
  let pos = 0;

  while (pos < input.length) {
    const code = input.charCodeAt(pos);
    if (isWs(code)) {
      pos += 1;
      continue;
    }
    const ch = input[pos];
    const next = input[pos + 1];
    switch (ch) {
      case "+":
        tokens.push({ kind: "Plus" });
        pos += 1;
        break;
      case "-":
        tokens.push({ kind: "Minus" });
        pos += 1;
        break;
      case "*":
        tokens.push({ kind: "Star" });
        pos += 1;
        break;
      case "/":
        tokens.push({ kind: "Slash" });
        pos += 1;
        break;
      case "%":
        tokens.push({ kind: "Percent" });
        pos += 1;
        break;
      case "(":
        tokens.push({ kind: "LParen" });
        pos += 1;
        break;
      case ")":
        tokens.push({ kind: "RParen" });
        pos += 1;
        break;
      case ",":
        tokens.push({ kind: "Comma" });
        pos += 1;
        break;
      case "!":
        if (next === "=") {
          tokens.push({ kind: "NotEq" });
          pos += 2;
        } else {
          tokens.push({ kind: "Bang" });
          pos += 1;
        }
        break;
      case "=":
        if (next === "=") {
          tokens.push({ kind: "EqEq" });
          pos += 2;
        } else {
          return { ok: false, error: "LexError" };
        }
        break;
      case "<":
        if (next === "=") {
          tokens.push({ kind: "Lte" });
          pos += 2;
        } else {
          tokens.push({ kind: "Lt" });
          pos += 1;
        }
        break;
      case ">":
        if (next === "=") {
          tokens.push({ kind: "Gte" });
          pos += 2;
        } else {
          tokens.push({ kind: "Gt" });
          pos += 1;
        }
        break;
      case "&":
        if (next === "&") {
          tokens.push({ kind: "AndAnd" });
          pos += 2;
        } else {
          return { ok: false, error: "LexError" };
        }
        break;
      case "|":
        if (next === "|") {
          tokens.push({ kind: "OrOr" });
          pos += 2;
        } else {
          return { ok: false, error: "LexError" };
        }
        break;
      case "?":
        if (next === "?") {
          tokens.push({ kind: "NullCoal" });
          pos += 2;
        } else {
          return { ok: false, error: "LexError" };
        }
        break;
      case '"': {
        pos += 1;
        let out = "";
        let closed = false;
        while (pos < input.length) {
          const cur = input[pos];
          if (cur === '"') {
            pos += 1;
            closed = true;
            break;
          }
          if (cur === "\\") {
            pos += 1;
            const esc = input[pos];
            if (esc === undefined) return { ok: false, error: "LexError" };
            pos += 1;
            if (esc === "n") out += "\n";
            else if (esc === "r") out += "\r";
            else if (esc === "t") out += "\t";
            else if (esc === '"') out += '"';
            else if (esc === "\\") out += "\\";
            else return { ok: false, error: "LexError" };
          } else if (cur !== undefined) {
            out += cur;
            pos += 1;
          }
        }
        if (!closed) return { ok: false, error: "LexError" };
        tokens.push({ kind: "Str", value: out });
        break;
      }
      default: {
        if (isDigit(code)) {
          const start = pos;
          while (pos < input.length && isDigit(input.charCodeAt(pos))) {
            pos += 1;
          }
          const val = BigInt(input.slice(start, pos));
          if (val > U64_MAX) return { ok: false, error: "IntOverflow" };
          tokens.push({ kind: "Int", value: val });
        } else if (isIdentStart(code)) {
          const start = pos;
          while (pos < input.length && isIdentCont(input.charCodeAt(pos))) {
            pos += 1;
          }
          const word = input.slice(start, pos);
          if (word === "null") tokens.push({ kind: "Null" });
          else if (word === "true") tokens.push({ kind: "Bool", value: true });
          else if (word === "false") tokens.push({ kind: "Bool", value: false });
          else tokens.push({ kind: "Ident", value: word });
        } else {
          return { ok: false, error: "LexError" };
        }
        break;
      }
    }
  }
  return { ok: true, value: tokens };
}

type BinOp =
  | "NullCoal"
  | "Or"
  | "And"
  | "Eq"
  | "Neq"
  | "Lt"
  | "Lte"
  | "Gt"
  | "Gte"
  | "Add"
  | "Sub"
  | "Mul"
  | "Div"
  | "Rem";

type Expr =
  | { readonly kind: "Null" }
  | { readonly kind: "Bool"; readonly value: boolean }
  | { readonly kind: "IntLit"; readonly value: bigint }
  | { readonly kind: "Str"; readonly value: string }
  | { readonly kind: "Ident"; readonly name: string }
  | { readonly kind: "UnaryNeg"; readonly expr: Expr }
  | { readonly kind: "UnaryNot"; readonly expr: Expr }
  | { readonly kind: "Binary"; readonly op: BinOp; readonly lhs: Expr; readonly rhs: Expr }
  | { readonly kind: "Call"; readonly name: string; readonly args: readonly Expr[] };

function infixBp(tok: Token): readonly [number, number, BinOp] | null {
  switch (tok.kind) {
    case "NullCoal":
      return [2, 1, "NullCoal"];
    case "OrOr":
      return [3, 4, "Or"];
    case "AndAnd":
      return [5, 6, "And"];
    case "EqEq":
      return [7, 8, "Eq"];
    case "NotEq":
      return [7, 8, "Neq"];
    case "Lt":
      return [9, 10, "Lt"];
    case "Lte":
      return [9, 10, "Lte"];
    case "Gt":
      return [9, 10, "Gt"];
    case "Gte":
      return [9, 10, "Gte"];
    case "Plus":
      return [11, 12, "Add"];
    case "Minus":
      return [11, 12, "Sub"];
    case "Star":
      return [13, 14, "Mul"];
    case "Slash":
      return [13, 14, "Div"];
    case "Percent":
      return [13, 14, "Rem"];
    default:
      return null;
  }
}

function parseTokens(tokens: readonly Token[]): Result<Expr, EvalError> {
  if (tokens.length === 0) return { ok: false, error: "ParseError" };
  let pos = 0;

  function peek(): Token | undefined {
    return tokens[pos];
  }

  function advance(): Token | undefined {
    const t = tokens[pos];
    if (t !== undefined) pos += 1;
    return t;
  }

  function parseExpr(minBp: number): Result<Expr, EvalError> {
    const tok = advance();
    if (tok === undefined) return { ok: false, error: "ParseError" };

    let lhs: Expr;
    switch (tok.kind) {
      case "Null":
        lhs = { kind: "Null" };
        break;
      case "Bool":
        lhs = { kind: "Bool", value: tok.value };
        break;
      case "Int":
        lhs = { kind: "IntLit", value: tok.value };
        break;
      case "Str":
        lhs = { kind: "Str", value: tok.value };
        break;
      case "Ident": {
        if (peek()?.kind === "LParen") {
          advance(); // '('
          const args: Expr[] = [];
          if (peek()?.kind !== "RParen") {
            for (;;) {
              const arg = parseExpr(0);
              if (!arg.ok) return arg;
              args.push(arg.value);
              const sep = peek()?.kind;
              if (sep === "Comma") {
                advance();
              } else if (sep === "RParen") {
                break;
              } else {
                return { ok: false, error: "ParseError" };
              }
            }
          }
          advance(); // ')'
          lhs = { kind: "Call", name: tok.value, args };
        } else {
          lhs = { kind: "Ident", name: tok.value };
        }
        break;
      }
      case "Minus": {
        const rhs = parseExpr(15);
        if (!rhs.ok) return rhs;
        lhs = { kind: "UnaryNeg", expr: rhs.value };
        break;
      }
      case "Bang": {
        const rhs = parseExpr(15);
        if (!rhs.ok) return rhs;
        lhs = { kind: "UnaryNot", expr: rhs.value };
        break;
      }
      case "LParen": {
        const inner = parseExpr(0);
        if (!inner.ok) return inner;
        if (advance()?.kind !== "RParen") {
          return { ok: false, error: "ParseError" };
        }
        lhs = inner.value;
        break;
      }
      default:
        return { ok: false, error: "ParseError" };
    }

    for (;;) {
      const nextTok = peek();
      if (nextTok === undefined) break;
      const bp = infixBp(nextTok);
      if (bp === null) break;
      const [lbp, rbp, op] = bp;
      if (lbp < minBp) break;
      advance();
      const rhs = parseExpr(rbp);
      if (!rhs.ok) return rhs;
      lhs = { kind: "Binary", op, lhs, rhs: rhs.value };
    }
    return { ok: true, value: lhs };
  }

  const expr = parseExpr(0);
  if (!expr.ok) return expr;
  if (peek() !== undefined) return { ok: false, error: "ParseError" };
  return expr;
}

function checkedI64(v: bigint): Result<Value, EvalError> {
  if (v < I64_MIN || v > I64_MAX) {
    return { ok: false, error: "IntOverflow" };
  }
  return { ok: true, value: { kind: "Int", value: v } };
}

function valuesEqual(a: Value, b: Value): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "Null") return true;
  if (a.kind === "Bool" && b.kind === "Bool") return a.value === b.value;
  if (a.kind === "Int" && b.kind === "Int") return a.value === b.value;
  if (a.kind === "Str" && b.kind === "Str") return a.value === b.value;
  return false;
}

function cmpUtf8(a: string, b: string): -1 | 0 | 1 {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  const len = Math.min(ea.length, eb.length);
  for (let i = 0; i < len; i += 1) {
    const ba = ea[i] ?? 0;
    const bb = eb[i] ?? 0;
    if (ba < bb) return -1;
    if (ba > bb) return 1;
  }
  if (ea.length < eb.length) return -1;
  if (ea.length > eb.length) return 1;
  return 0;
}

function evalBuiltin(name: string, args: readonly Value[]): Result<Value, EvalError> | null {
  switch (name) {
    case "len": {
      if (args.length !== 1) return { ok: false, error: "ArityMismatch" };
      const a0 = args[0];
      if (a0 === undefined || a0.kind !== "Str") return { ok: false, error: "TypeError" };
      return { ok: true, value: { kind: "Int", value: BigInt(Array.from(a0.value).length) } };
    }
    case "abs": {
      if (args.length !== 1) return { ok: false, error: "ArityMismatch" };
      const a0 = args[0];
      if (a0 === undefined || a0.kind !== "Int") return { ok: false, error: "TypeError" };
      if (a0.value === I64_MIN) return { ok: false, error: "IntOverflow" };
      return { ok: true, value: { kind: "Int", value: a0.value < 0n ? -a0.value : a0.value } };
    }
    case "min":
    case "max": {
      if (args.length !== 2) return { ok: false, error: "ArityMismatch" };
      const a0 = args[0];
      const a1 = args[1];
      if (a0 === undefined || a1 === undefined || a0.kind !== "Int" || a1.kind !== "Int") {
        return { ok: false, error: "TypeError" };
      }
      const chosen = name === "min" ? (a0.value < a1.value ? a0.value : a1.value) : a0.value > a1.value ? a0.value : a1.value;
      return { ok: true, value: { kind: "Int", value: chosen } };
    }
    case "substr": {
      if (args.length !== 3) return { ok: false, error: "ArityMismatch" };
      const a0 = args[0];
      const a1 = args[1];
      const a2 = args[2];
      if (
        a0 === undefined ||
        a1 === undefined ||
        a2 === undefined ||
        a0.kind !== "Str" ||
        a1.kind !== "Int" ||
        a2.kind !== "Int"
      ) {
        return { ok: false, error: "TypeError" };
      }
      if (a1.value < 0n || a2.value < 0n) {
        return { ok: false, error: "IndexOutOfBounds" };
      }
      const chars = Array.from(a0.value);
      const total = BigInt(chars.length);
      if (a1.value > total || a1.value + a2.value > total) {
        return { ok: false, error: "IndexOutOfBounds" };
      }
      const start = Number(a1.value);
      const len = Number(a2.value);
      return { ok: true, value: { kind: "Str", value: chars.slice(start, start + len).join("") } };
    }
    case "to_str": {
      if (args.length !== 1) return { ok: false, error: "ArityMismatch" };
      const a0 = args[0];
      if (a0 === undefined) return { ok: false, error: "ArityMismatch" };
      let s: string;
      if (a0.kind === "Null") s = "null";
      else if (a0.kind === "Bool") s = a0.value ? "true" : "false";
      else if (a0.kind === "Int") s = a0.value.toString();
      else s = a0.value;
      return { ok: true, value: { kind: "Str", value: s } };
    }
    default:
      return null;
  }
}

function evalExpr(expr: Expr, env: EvalEnv): Result<Value, EvalError> {
  switch (expr.kind) {
    case "Null":
      return { ok: true, value: { kind: "Null" } };
    case "Bool":
      return { ok: true, value: { kind: "Bool", value: expr.value } };
    case "IntLit":
      return checkedI64(expr.value);
    case "Str":
      return { ok: true, value: { kind: "Str", value: expr.value } };
    case "Ident": {
      const val = env.vars?.get(expr.name);
      if (val === undefined) return { ok: false, error: "UnknownIdent" };
      return { ok: true, value: val };
    }
    case "UnaryNeg": {
      if (expr.expr.kind === "IntLit" && expr.expr.value === I64_MAX + 1n) {
        return { ok: true, value: { kind: "Int", value: I64_MIN } };
      }
      const inner = evalExpr(expr.expr, env);
      if (!inner.ok) return inner;
      if (inner.value.kind !== "Int") return { ok: false, error: "TypeError" };
      return checkedI64(-inner.value.value);
    }
    case "UnaryNot": {
      const inner = evalExpr(expr.expr, env);
      if (!inner.ok) return inner;
      if (inner.value.kind !== "Bool") return { ok: false, error: "TypeError" };
      return { ok: true, value: { kind: "Bool", value: !inner.value.value } };
    }
    case "Call": {
      const args: Value[] = [];
      for (const ae of expr.args) {
        const ev = evalExpr(ae, env);
        if (!ev.ok) return ev;
        args.push(ev.value);
      }
      const custom = env.fns?.get(expr.name);
      if (custom !== undefined) return custom(args);
      const builtin = evalBuiltin(expr.name, args);
      if (builtin !== null) return builtin;
      return { ok: false, error: "UnknownFunction" };
    }
    case "Binary": {
      if (expr.op === "NullCoal") {
        const l = evalExpr(expr.lhs, env);
        if (!l.ok) return l;
        if (l.value.kind !== "Null") return l;
        return evalExpr(expr.rhs, env);
      }
      if (expr.op === "And") {
        const l = evalExpr(expr.lhs, env);
        if (!l.ok) return l;
        if (l.value.kind !== "Bool") return { ok: false, error: "TypeError" };
        if (!l.value.value) return { ok: true, value: { kind: "Bool", value: false } };
        const r = evalExpr(expr.rhs, env);
        if (!r.ok) return r;
        if (r.value.kind !== "Bool") return { ok: false, error: "TypeError" };
        return r;
      }
      if (expr.op === "Or") {
        const l = evalExpr(expr.lhs, env);
        if (!l.ok) return l;
        if (l.value.kind !== "Bool") return { ok: false, error: "TypeError" };
        if (l.value.value) return { ok: true, value: { kind: "Bool", value: true } };
        const r = evalExpr(expr.rhs, env);
        if (!r.ok) return r;
        if (r.value.kind !== "Bool") return { ok: false, error: "TypeError" };
        return r;
      }

      const l = evalExpr(expr.lhs, env);
      if (!l.ok) return l;
      const r = evalExpr(expr.rhs, env);
      if (!r.ok) return r;

      if (expr.op === "Eq") {
        return { ok: true, value: { kind: "Bool", value: valuesEqual(l.value, r.value) } };
      }
      if (expr.op === "Neq") {
        return { ok: true, value: { kind: "Bool", value: !valuesEqual(l.value, r.value) } };
      }

      if (expr.op === "Lt" || expr.op === "Lte" || expr.op === "Gt" || expr.op === "Gte") {
        let ord: -1 | 0 | 1;
        if (l.value.kind === "Int" && r.value.kind === "Int") {
          ord = l.value.value < r.value.value ? -1 : l.value.value > r.value.value ? 1 : 0;
        } else if (l.value.kind === "Str" && r.value.kind === "Str") {
          ord = cmpUtf8(l.value.value, r.value.value);
        } else {
          return { ok: false, error: "TypeError" };
        }
        const ok =
          expr.op === "Lt"
            ? ord < 0
            : expr.op === "Lte"
              ? ord <= 0
              : expr.op === "Gt"
                ? ord > 0
                : ord >= 0;
        return { ok: true, value: { kind: "Bool", value: ok } };
      }

      if (expr.op === "Add") {
        if (l.value.kind === "Int" && r.value.kind === "Int") {
          return checkedI64(l.value.value + r.value.value);
        }
        if (l.value.kind === "Str" && r.value.kind === "Str") {
          return { ok: true, value: { kind: "Str", value: l.value.value + r.value.value } };
        }
        return { ok: false, error: "TypeError" };
      }

      if (l.value.kind !== "Int" || r.value.kind !== "Int") {
        return { ok: false, error: "TypeError" };
      }
      if (expr.op === "Sub") return checkedI64(l.value.value - r.value.value);
      if (expr.op === "Mul") return checkedI64(l.value.value * r.value.value);
      if (r.value.value === 0n) return { ok: false, error: "DivByZero" };
      if (l.value.value === I64_MIN && r.value.value === -1n) {
        return { ok: false, error: "IntOverflow" };
      }
      if (expr.op === "Div") return checkedI64(l.value.value / r.value.value);
      return checkedI64(l.value.value % r.value.value);
    }
  }
}

export function evaluate(input: string, env: EvalEnv = {}): Result<Value, EvalError> {
  const lexRes = tokenize(input);
  if (!lexRes.ok) return lexRes;
  const astRes = parseTokens(lexRes.value);
  if (!astRes.ok) return astRes;
  return evalExpr(astRes.value, env);
}
