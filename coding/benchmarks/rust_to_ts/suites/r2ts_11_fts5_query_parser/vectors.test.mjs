import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { parseQuery, formatQuery } = await import(target);

function mustFormat(q) {
  const res = parseQuery(q);
  assert.equal(res.ok, true, `expected ok query "${q}", got ${JSON.stringify(res)}`);
  return formatQuery(res.value);
}

test("parses single term and prefix term", () => {
  assert.equal(mustFormat("rust"), "term(rust)");
  assert.equal(mustFormat("rust*"), "prefix(rust*)");
});

test("parses exact phrase, escaped double quotes, and phrase prefix", () => {
  assert.equal(mustFormat('"hello   world"'), 'phrase("hello world")');
  assert.equal(mustFormat('"say ""hi"""'), 'phrase("say "hi"")');
  assert.equal(mustFormat('"full text"*'), 'phrase_prefix("full text"*)');
});

test("implicit AND binds adjacent terms left-associatively", () => {
  assert.equal(mustFormat("a b c"), "(and (and term(a) term(b)) term(c))");
});

test("enforces operator precedence NOT > AND > OR", () => {
  assert.equal(
    mustFormat("a OR b AND c NOT d"),
    "(or term(a) (and term(b) (not term(c) term(d))))",
  );
  assert.equal(
    mustFormat("a NOT b OR c NOT d"),
    "(or (not term(a) term(b)) (not term(c) term(d)))",
  );
});

test("keywords AND/OR/NOT/NEAR are case-sensitive; lowercase are bare terms", () => {
  assert.equal(mustFormat("and or not near"), "(and (and (and term(and) term(or)) term(not)) term(near))");
});

test("parentheses override default operator precedence", () => {
  assert.equal(
    mustFormat("(a OR b) AND (c OR d)"),
    "(and (or term(a) term(b)) (or term(c) term(d)))",
  );
});

test("parses single column, negated column, and column-set filters", () => {
  assert.equal(mustFormat("title:rust*"), "col(title: prefix(rust*))");
  assert.equal(mustFormat("-body:spam"), "col(-body: term(spam))");
  assert.equal(mustFormat("{title summary}:(a OR b)"), "col({title summary}: (or term(a) term(b)))");
  assert.equal(mustFormat("-{tags notes}:deprecated"), "col(-{tags notes}: term(deprecated))");
});

test("parses NEAR with default distance 10 and explicit distance", () => {
  assert.equal(mustFormat("NEAR(rust async)"), "near(10, term(rust), term(async))");
  assert.equal(
    mustFormat('NEAR("zero copy" parser* fast, 3)'),
    'near(3, phrase("zero copy"), prefix(parser*), term(fast))',
  );
  assert.equal(mustFormat("NEAR(a b, 0)"), "near(0, term(a), term(b))");
});

test("rejects NEAR with fewer than two terms or invalid distance", () => {
  assert.deepEqual(parseQuery("NEAR(onlyone)"), {
    ok: false,
    error: { code: "NearRequiresTwoTerms", byteOffset: 0 },
  });
  assert.deepEqual(parseQuery("NEAR(a b, -1)"), {
    ok: false,
    error: { code: "InvalidNearDistance", byteOffset: 10 },
  });
  assert.deepEqual(parseQuery("NEAR(a b, abc)"), {
    ok: false,
    error: { code: "InvalidNearDistance", byteOffset: 10 },
  });
});

test("rejects leading or trailing binary operators with UnexpectedOperator / UnexpectedToken", () => {
  assert.deepEqual(parseQuery("NOT foo"), {
    ok: false,
    error: { code: "UnexpectedOperator", byteOffset: 0 },
  });
  assert.deepEqual(parseQuery("AND foo"), {
    ok: false,
    error: { code: "UnexpectedOperator", byteOffset: 0 },
  });
  assert.deepEqual(parseQuery("foo OR"), {
    ok: false,
    error: { code: "UnexpectedToken", byteOffset: 6 },
  });
});

test("rejects empty query, empty phrase, and unterminated quotes", () => {
  assert.deepEqual(parseQuery("   \t\n "), {
    ok: false,
    error: { code: "EmptyQuery", byteOffset: 0 },
  });
  assert.deepEqual(parseQuery('""'), {
    ok: false,
    error: { code: "EmptyPhrase", byteOffset: 0 },
  });
  assert.deepEqual(parseQuery('   "   "'), {
    ok: false,
    error: { code: "EmptyPhrase", byteOffset: 3 },
  });
  assert.deepEqual(parseQuery('foo "unterminated'), {
    ok: false,
    error: { code: "UnterminatedString", byteOffset: 4 },
  });
});

test("reports exact UTF-8 byte offsets after multi-byte Unicode characters", () => {
  // "café " -> c(1) a(1) f(1) é(2) space(1) = 6 bytes!
  assert.deepEqual(parseQuery("café @bad"), {
    ok: false,
    error: { code: "UnexpectedToken", byteOffset: 6 },
  });
  // "日本語 " -> 3*3 + 1 = 10 bytes!
  assert.deepEqual(parseQuery('日本語 "open'), {
    ok: false,
    error: { code: "UnterminatedString", byteOffset: 10 },
  });
});

test("rejects unclosed parens, unclosed braces, and empty column sets", () => {
  assert.deepEqual(parseQuery("(a OR b"), {
    ok: false,
    error: { code: "UnclosedParen", byteOffset: 0 },
  });
  assert.deepEqual(parseQuery("{title body"), {
    ok: false,
    error: { code: "UnclosedBrace", byteOffset: 0 },
  });
  assert.deepEqual(parseQuery("{}:foo"), {
    ok: false,
    error: { code: "InvalidColumnFilter", byteOffset: 0 },
  });
  assert.deepEqual(parseQuery("-col foo"), {
    ok: false,
    error: { code: "InvalidColumnFilter", byteOffset: 5 },
  });
});

test("rejects stray closing paren or unexpected trailing tokens", () => {
  assert.deepEqual(parseQuery("a b)"), {
    ok: false,
    error: { code: "UnexpectedToken", byteOffset: 3 },
  });
  assert.deepEqual(parseQuery("*foo"), {
    ok: false,
    error: { code: "UnexpectedToken", byteOffset: 0 },
  });
});

test("handles complex nested real-world FTS5 query", () => {
  const q = 'title:"memory safety" AND ({body summary}:NEAR(rust* borrow, 5) NOT legacy) OR tag:systems';
  assert.equal(
    mustFormat(q),
    '(or (and col(title: phrase("memory safety")) (not col({body summary}: near(5, prefix(rust*), term(borrow))) term(legacy))) col(tag: term(systems)))',
  );
});
