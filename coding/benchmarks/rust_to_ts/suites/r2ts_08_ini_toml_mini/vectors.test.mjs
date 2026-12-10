import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { parseToml } = await import(target);

function mustParse(src) {
  const res = parseToml(src);
  assert.equal(res.ok, true, `expected ok TOML, got ${JSON.stringify(res)}`);
  return res.value;
}

test("parses top-level scalars, comments, and blank lines", () => {
  const doc = mustParse(`
    # comment
    title = "DripWaves" # inline comment
    enabled = true
    disabled = false
    count = 1_000_000
    neg = -42
    hex = 0xdead_beef
  `);
  assert.deepEqual(doc.get("title"), { kind: "Str", value: "DripWaves" });
  assert.deepEqual(doc.get("enabled"), { kind: "Bool", value: true });
  assert.deepEqual(doc.get("disabled"), { kind: "Bool", value: false });
  assert.deepEqual(doc.get("count"), { kind: "Int", value: 1000000n });
  assert.deepEqual(doc.get("neg"), { kind: "Int", value: -42n });
  assert.deepEqual(doc.get("hex"), { kind: "Int", value: 0xdeadbeefn });
});

test("keys are returned in deterministic sorted ASCII order like BTreeMap", () => {
  const doc = mustParse(`z = 1\na = 2\nm = 3\n`);
  assert.deepEqual(Array.from(doc.keys()), ["a", "m", "z"]);
});

test("supports basic string escapes including \\uXXXX and literal strings", () => {
  const doc = mustParse(`
    basic = "line1\\nline2\\t\\"quoted\\"\\\\\\u03B1"
    literal = 'C:\\Users\\name\\t\\n'
  `);
  assert.deepEqual(doc.get("basic"), { kind: "Str", value: 'line1\nline2\t"quoted"\\α' });
  assert.deepEqual(doc.get("literal"), { kind: "Str", value: "C:\\Users\\name\\t\\n" });
});

test("supports tables, nested tables, and implicit super-table reopening", () => {
  const doc = mustParse(`
    [a.b]
    x = 1
    [a]
    y = 2
  `);
  const a = doc.get("a").value;
  assert.deepEqual(a.get("y"), { kind: "Int", value: 2n });
  assert.deepEqual(a.get("b").value.get("x"), { kind: "Int", value: 1n });
});

test("supports dotted keys and quoted key segments", () => {
  const doc = mustParse(`
    a.b."c.d" = 99
    'e f'.g = "ok"
  `);
  assert.deepEqual(doc.get("a").value.get("b").value.get("c.d"), { kind: "Int", value: 99n });
  assert.deepEqual(doc.get("e f").value.get("g"), { kind: "Str", value: "ok" });
});

test("supports multiline arrays with comments, trailing commas, and nested arrays", () => {
  const doc = mustParse(`
    arr = [
      1, # first
      [2, 3,],
      { k = "v" },
    ]
  `);
  const arr = doc.get("arr");
  assert.equal(arr.kind, "Array");
  assert.equal(arr.value.length, 3);
  assert.deepEqual(arr.value[0], { kind: "Int", value: 1n });
  assert.deepEqual(arr.value[1], {
    kind: "Array",
    value: [{ kind: "Int", value: 2n }, { kind: "Int", value: 3n }],
  });
  assert.deepEqual(arr.value[2].value.get("k"), { kind: "Str", value: "v" });
});

test("supports empty and nested inline tables", () => {
  const doc = mustParse(`
    empty = {}
    point = { x = 1, y = 2, meta.tag = "pt" }
  `);
  assert.equal(doc.get("empty").value.size, 0);
  const pt = doc.get("point").value;
  assert.deepEqual(pt.get("x"), { kind: "Int", value: 1n });
  assert.deepEqual(pt.get("meta").value.get("tag"), { kind: "Str", value: "pt" });
});

test("reports exact line number on duplicate key and duplicate table", () => {
  assert.deepEqual(parseToml("a = 1\nb = 2\na = 3\n"), {
    ok: false,
    error: { code: "DuplicateKey", line: 3 },
  });
  assert.deepEqual(parseToml("[srv]\nhost = 'a'\n\n[srv]\nport = 80\n"), {
    ok: false,
    error: { code: "DuplicateTable", line: 4 },
  });
});

test("reports TypeConflict when extending scalar or inline table", () => {
  assert.deepEqual(parseToml("a = 1\na.b = 2\n"), {
    ok: false,
    error: { code: "TypeConflict", line: 2 },
  });
  assert.deepEqual(parseToml("p = { x = 1 }\n[p.sub]\ny = 2\n"), {
    ok: false,
    error: { code: "TypeConflict", line: 2 },
  });
});

test("rejects trailing comma and newline inside inline tables", () => {
  assert.deepEqual(parseToml("t = { a = 1, }\n"), {
    ok: false,
    error: { code: "TrailingCommaInInlineTable", line: 1 },
  });
  assert.deepEqual(parseToml("t = {\n a = 1 }\n"), {
    ok: false,
    error: { code: "NewlineInInlineTable", line: 1 },
  });
});

test("rejects leading zeros, bad underscores, and i64 overflow in integers", () => {
  assert.deepEqual(parseToml("n = 01\n"), { ok: false, error: { code: "InvalidNumber", line: 1 } });
  assert.deepEqual(parseToml("n = 1__2\n"), { ok: false, error: { code: "InvalidNumber", line: 1 } });
  assert.deepEqual(parseToml("n = _1\n"), { ok: false, error: { code: "UnexpectedToken", line: 1 } });
  assert.deepEqual(parseToml("n = 9223372036854775808\n"), {
    ok: false,
    error: { code: "NumberOverflow", line: 1 },
  });
  const bounds = mustParse("min = -9223372036854775808\nmax = 9223372036854775807\n");
  assert.deepEqual(bounds.get("min"), { kind: "Int", value: -9223372036854775808n });
  assert.deepEqual(bounds.get("max"), { kind: "Int", value: 9223372036854775807n });
});

test("rejects unterminated strings and invalid escape sequences with accurate line numbers", () => {
  assert.deepEqual(parseToml("a = 1\nb = \"unterminated\nc = 3\n"), {
    ok: false,
    error: { code: "UnterminatedString", line: 2 },
  });
  assert.deepEqual(parseToml("a = \"bad \\q escape\"\n"), {
    ok: false,
    error: { code: "InvalidEscape", line: 1 },
  });
  assert.deepEqual(parseToml("a = \"\\uD800\"\n"), {
    ok: false,
    error: { code: "InvalidEscape", line: 1 },
  });
});

test("rejects trailing garbage on a key-value line or table header", () => {
  assert.deepEqual(parseToml("a = 1 b = 2\n"), {
    ok: false,
    error: { code: "UnexpectedToken", line: 1 },
  });
  assert.deepEqual(parseToml("[sec] extra\n"), {
    ok: false,
    error: { code: "UnexpectedToken", line: 1 },
  });
});

test("handles prototype-sensitive keys safely (__proto__, constructor, toString)", () => {
  const doc = mustParse(`
    __proto__ = 1
    constructor = 2
    toString = "safe"
  `);
  assert.deepEqual(doc.get("__proto__"), { kind: "Int", value: 1n });
  assert.deepEqual(doc.get("constructor"), { kind: "Int", value: 2n });
  assert.deepEqual(doc.get("toString"), { kind: "Str", value: "safe" });
});

test("handles CRLF line endings and empty input", () => {
  const empty = mustParse("   # only comment\r\n\r\n");
  assert.equal(empty.size, 0);
  const crlf = mustParse("[a]\r\nk = 1\r\n");
  assert.deepEqual(crlf.get("a").value.get("k"), { kind: "Int", value: 1n });
});
