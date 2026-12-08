import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { evaluate } = await import(target);

test("respects arithmetic operator precedence and unary binding", () => {
  assert.deepEqual(evaluate("1 + 2 * 3 - 4 / 2"), { ok: true, value: { kind: "Int", value: 5n } });
  assert.deepEqual(evaluate("(1 + 2) * (3 - 4)"), { ok: true, value: { kind: "Int", value: -3n } });
  assert.deepEqual(evaluate("--5 + -3"), { ok: true, value: { kind: "Int", value: 2n } });
});

test("integer division and remainder truncate toward zero like Rust", () => {
  assert.deepEqual(evaluate("-7 / 2"), { ok: true, value: { kind: "Int", value: -3n } });
  assert.deepEqual(evaluate("-7 % 2"), { ok: true, value: { kind: "Int", value: -1n } });
  assert.deepEqual(evaluate("7 % -2"), { ok: true, value: { kind: "Int", value: 1n } });
});

test("division and modulo by zero return DivByZero", () => {
  assert.deepEqual(evaluate("10 / 0"), { ok: false, error: "DivByZero" });
  assert.deepEqual(evaluate("10 % (3 - 3)"), { ok: false, error: "DivByZero" });
});

test("exact i64::MIN literal and checked i64 overflow on neg, add, mul, div, rem", () => {
  assert.deepEqual(evaluate("-9223372036854775808"), {
    ok: true,
    value: { kind: "Int", value: -9223372036854775808n },
  });
  assert.deepEqual(evaluate("9223372036854775808"), { ok: false, error: "IntOverflow" });
  assert.deepEqual(evaluate("-(-9223372036854775808)"), { ok: false, error: "IntOverflow" });
  assert.deepEqual(evaluate("-9223372036854775808 / -1"), { ok: false, error: "IntOverflow" });
  assert.deepEqual(evaluate("-9223372036854775808 % -1"), { ok: false, error: "IntOverflow" });
  assert.deepEqual(evaluate("9223372036854775807 + 1"), { ok: false, error: "IntOverflow" });
  assert.deepEqual(evaluate("abs(-9223372036854775808)"), { ok: false, error: "IntOverflow" });
});

test("short-circuits && and || without evaluating RHS side effects or errors", () => {
  let calls = 0;
  const fns = new Map([
    [
      "spy",
      () => {
        calls += 1;
        return { ok: true, value: { kind: "Bool", value: true } };
      },
    ],
  ]);
  assert.deepEqual(evaluate("false && spy()", { fns }), { ok: true, value: { kind: "Bool", value: false } });
  assert.deepEqual(evaluate("false && (1 / 0 == 0)", { fns }), { ok: true, value: { kind: "Bool", value: false } });
  assert.deepEqual(evaluate("true || spy()", { fns }), { ok: true, value: { kind: "Bool", value: true } });
  assert.deepEqual(evaluate("true || (1 / 0 == 0)", { fns }), { ok: true, value: { kind: "Bool", value: true } });
  assert.equal(calls, 0);

  assert.deepEqual(evaluate("true && spy()", { fns }), { ok: true, value: { kind: "Bool", value: true } });
  assert.equal(calls, 1);
});

test("null-coalescing ?? short-circuits and is right-associative with lowest precedence", () => {
  let calls = 0;
  const fns = new Map([
    [
      "fallback",
      () => {
        calls += 1;
        return { ok: true, value: { kind: "Int", value: 99n } };
      },
    ],
  ]);
  assert.deepEqual(evaluate("0 ?? fallback()", { fns }), { ok: true, value: { kind: "Int", value: 0n } });
  assert.deepEqual(evaluate("false ?? fallback()", { fns }), { ok: true, value: { kind: "Bool", value: false } });
  assert.equal(calls, 0);

  assert.deepEqual(evaluate("null ?? null ?? fallback()", { fns }), {
    ok: true,
    value: { kind: "Int", value: 99n },
  });
  assert.equal(calls, 1);

  // ?? has lower precedence than || and ==
  assert.deepEqual(evaluate("null ?? false || true"), {
    ok: true,
    value: { kind: "Bool", value: true },
  });
});

test("&& binds tighter than || and strict bool typing is enforced", () => {
  assert.deepEqual(evaluate("true || false && false"), { ok: true, value: { kind: "Bool", value: true } });
  assert.deepEqual(evaluate("1 && true"), { ok: false, error: "TypeError" });
  assert.deepEqual(evaluate("true && 1"), { ok: false, error: "TypeError" });
  assert.deepEqual(evaluate("!0"), { ok: false, error: "TypeError" });
});

test("cross-type == and != work cleanly while ordering rejects mixed types", () => {
  assert.deepEqual(evaluate('1 == "1"'), { ok: true, value: { kind: "Bool", value: false } });
  assert.deepEqual(evaluate('1 != "1"'), { ok: true, value: { kind: "Bool", value: true } });
  assert.deepEqual(evaluate("null == null"), { ok: true, value: { kind: "Bool", value: true } });
  assert.deepEqual(evaluate('1 < "2"'), { ok: false, error: "TypeError" });
  assert.deepEqual(evaluate('"abc" < "abd"'), { ok: true, value: { kind: "Bool", value: true } });
});

test("string concatenation and escapes work cleanly, rejecting mixed +", () => {
  assert.deepEqual(evaluate('"hi\\n" + "there\\"!"'), {
    ok: true,
    value: { kind: "Str", value: 'hi\nthere"!' },
  });
  assert.deepEqual(evaluate('"a" + 1'), { ok: false, error: "TypeError" });
});

test("builtins len, abs, min, max, substr (Unicode scalar-indexed), to_str", () => {
  assert.deepEqual(evaluate('len("héllo🚀")'), { ok: true, value: { kind: "Int", value: 6n } });
  assert.deepEqual(evaluate('substr("héllo🚀", 1, 5)'), {
    ok: true,
    value: { kind: "Str", value: "éllo🚀" },
  });
  assert.deepEqual(evaluate("min(10, max(-5, abs(-7)))"), {
    ok: true,
    value: { kind: "Int", value: 7n },
  });
  assert.deepEqual(evaluate("to_str(null) + \":\" + to_str(42) + \":\" + to_str(false)"), {
    ok: true,
    value: { kind: "Str", value: "null:42:false" },
  });
});

test("substr validates bounds and arity/type errors", () => {
  assert.deepEqual(evaluate('substr("abc", 2, 2)'), { ok: false, error: "IndexOutOfBounds" });
  assert.deepEqual(evaluate('substr("abc", -1, 1)'), { ok: false, error: "IndexOutOfBounds" });
  assert.deepEqual(evaluate('len("a", "b")'), { ok: false, error: "ArityMismatch" });
  assert.deepEqual(evaluate("len(123)"), { ok: false, error: "TypeError" });
  assert.deepEqual(evaluate("nope(1)"), { ok: false, error: "UnknownFunction" });
});

test("environment variables and custom function overrides", () => {
  const vars = new Map([
    ["x", { kind: "Int", value: 12n }],
    ["maybe", { kind: "Null" }],
  ]);
  const fns = new Map([
    [
      "double",
      (args) => {
        if (args.length !== 1) return { ok: false, error: "ArityMismatch" };
        if (args[0].kind !== "Int") return { ok: false, error: "TypeError" };
        return { ok: true, value: { kind: "Int", value: args[0].value * 2n } };
      },
    ],
  ]);
  assert.deepEqual(evaluate("double(maybe ?? x + 3)", { vars, fns }), {
    ok: true,
    value: { kind: "Int", value: 30n },
  });
  assert.deepEqual(evaluate("missing_var", { vars }), { ok: false, error: "UnknownIdent" });
});

test("rejects lex and parse errors cleanly", () => {
  assert.deepEqual(evaluate(""), { ok: false, error: "ParseError" });
  assert.deepEqual(evaluate("1 = 2"), { ok: false, error: "LexError" });
  assert.deepEqual(evaluate("1 & 2"), { ok: false, error: "LexError" });
  assert.deepEqual(evaluate('"unterminated'), { ok: false, error: "LexError" });
  assert.deepEqual(evaluate("(1 + 2"), { ok: false, error: "ParseError" });
  assert.deepEqual(evaluate("1 + 2 )"), { ok: false, error: "ParseError" });
  assert.deepEqual(evaluate("min(1,)"), { ok: false, error: "ParseError" });
});

test("UTF-8 byte comparison for strings matches Rust str::cmp on BMP vs Astral", () => {
  // U+FF00 (UTF-8: EF BC 80) vs U+10000 (UTF-8: F0 90 80 80) -> U+FF00 < U+10000 in UTF-8 (whereas UTF-16 reverses!)
  assert.deepEqual(evaluate('"\uFF00" < "\u{10000}"'), {
    ok: true,
    value: { kind: "Bool", value: true },
  });
});

test("nested function calls inside complex boolean and coalescing expressions", () => {
  const vars = new Map([["name", { kind: "Str", value: "drip" }]]);
  assert.deepEqual(
    evaluate('(len(name) == 4 && substr(name, 0, 2) == "dr") && (null ?? 7 * 6) == 42', { vars }),
    { ok: true, value: { kind: "Bool", value: true } },
  );
});
