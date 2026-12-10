import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { compilePattern, matchGlob, parseIgnoreRules, isIgnored } = await import(target);

function mustCompile(p) {
  const res = compilePattern(p);
  assert.equal(res.ok, true, `expected ok for ${p}, got ${JSON.stringify(res)}`);
  return res.value;
}

function mustRules(src) {
  const res = parseIgnoreRules(src);
  assert.equal(res.ok, true, `expected ok rules, got ${JSON.stringify(res)}`);
  return res.value;
}

test("unanchored *.log matches root and nested files", () => {
  const p = mustCompile("*.log");
  assert.equal(p.anchored, false);
  assert.equal(matchGlob(p, "app.log"), true);
  assert.equal(matchGlob(p, "var/logs/app.log"), true);
  assert.equal(matchGlob(p, "app.log.bak"), false);
});

test("anchored leading slash only matches root level", () => {
  const p = mustCompile("/*.log");
  assert.equal(p.anchored, true);
  assert.equal(matchGlob(p, "app.log"), true);
  assert.equal(matchGlob(p, "dir/app.log"), false);
});

test("internal slash anchors pattern to root", () => {
  const p = mustCompile("doc/frotz");
  assert.equal(p.anchored, true);
  assert.equal(matchGlob(p, "doc/frotz"), true);
  assert.equal(matchGlob(p, "a/doc/frotz"), false);
});

test("trailing slash restricts match to directories only", () => {
  const p = mustCompile("build/");
  assert.equal(p.dirOnly, true);
  assert.equal(p.anchored, false);
  assert.equal(matchGlob(p, "build", true), true);
  assert.equal(matchGlob(p, "packages/a/build", true), true);
  assert.equal(matchGlob(p, "build", false), false);
});

test("double-star slash matches zero, one, or many directories", () => {
  const p = mustCompile("a/**/b");
  assert.equal(matchGlob(p, "a/b"), true);
  assert.equal(matchGlob(p, "a/x/b"), true);
  assert.equal(matchGlob(p, "a/x/y/z/b"), true);
  assert.equal(matchGlob(p, "a/xb"), false);
});

test("leading double-star and trailing double-star", () => {
  const p1 = mustCompile("**/foo/bar");
  assert.equal(matchGlob(p1, "foo/bar"), true);
  assert.equal(matchGlob(p1, "x/y/foo/bar"), true);
  assert.equal(matchGlob(p1, "xfoo/bar"), false);

  const p2 = mustCompile("abc/**");
  assert.equal(matchGlob(p2, "abc/x"), true);
  assert.equal(matchGlob(p2, "abc/x/y/z"), true);
  assert.equal(matchGlob(p2, "x/abc/y"), false);
});

test("single star and question mark never cross directory separator", () => {
  const p1 = mustCompile("a/*/b");
  assert.equal(matchGlob(p1, "a/x/b"), true);
  assert.equal(matchGlob(p1, "a/x/y/b"), false);

  const p2 = mustCompile("a?b");
  assert.equal(matchGlob(p2, "axb"), true);
  assert.equal(matchGlob(p2, "a/b"), false);
});

test("character classes with ranges and negation [!0-9] / [^a-z]", () => {
  const p1 = mustCompile("file[0-9].txt");
  assert.equal(matchGlob(p1, "file0.txt"), true);
  assert.equal(matchGlob(p1, "file9.txt"), true);
  assert.equal(matchGlob(p1, "filea.txt"), false);

  const p2 = mustCompile("file[!0-9].txt");
  assert.equal(matchGlob(p2, "filea.txt"), true);
  assert.equal(matchGlob(p2, "file5.txt"), false);
  assert.equal(matchGlob(p2, "file/.txt"), false);
});

test("escaped special characters match literally", () => {
  const p1 = mustCompile("\\!important.txt");
  assert.equal(p1.negated, false);
  assert.equal(matchGlob(p1, "!important.txt"), true);

  const p2 = mustCompile("a\\*b\\?c\\[1\\]");
  assert.equal(matchGlob(p2, "a*b?c[1]"), true);
  assert.equal(matchGlob(p2, "axbyc1"), false);
});

test("rejects malformed patterns with exact error codes", () => {
  assert.deepEqual(compilePattern(""), { ok: false, error: "EmptyPattern" });
  assert.deepEqual(compilePattern("!"), { ok: false, error: "EmptyPattern" });
  assert.deepEqual(compilePattern("/"), { ok: false, error: "EmptyPattern" });
  assert.deepEqual(compilePattern("[abc"), { ok: false, error: "UnclosedCharClass" });
  assert.deepEqual(compilePattern("[]"), { ok: false, error: "EmptyCharClass" });
  assert.deepEqual(compilePattern("[z-a]"), { ok: false, error: "InvalidRange" });
  assert.deepEqual(compilePattern("foo\\"), { ok: false, error: "TrailingEscape" });
});

test("gitignore rules apply in order with negation overriding earlier ignore", () => {
  const rules = mustRules([
    "# comment",
    "*.log",
    "!important.log",
    "debug/*.log",
  ].join("\n"));
  assert.equal(isIgnored(rules, "a.log"), true);
  assert.equal(isIgnored(rules, "important.log"), false);
  assert.equal(isIgnored(rules, "sub/important.log"), false);
  assert.equal(isIgnored(rules, "debug/important.log"), true);
});

test("gitignore strips unescaped trailing spaces but preserves escaped trailing space", () => {
  const rules = mustRules("foo.txt   \nbar\\ \n\\#hash.txt\n");
  assert.equal(isIgnored(rules, "foo.txt"), true);
  assert.equal(isIgnored(rules, "foo.txt   "), false);
  assert.equal(isIgnored(rules, "bar "), true);
  assert.equal(isIgnored(rules, "bar"), false);
  assert.equal(isIgnored(rules, "#hash.txt"), true);
});

test("handles CRLF line endings in ignore files", () => {
  const rules = mustRules("*.tmp\r\n!keep.tmp\r\n");
  assert.equal(isIgnored(rules, "a.tmp"), true);
  assert.equal(isIgnored(rules, "keep.tmp"), false);
});

test("polynomial-time DP avoids catastrophic backtracking on repeated wildcards", () => {
  const p = mustCompile("*a*a*a*a*a*a*a*a*a*a*b");
  const evil = "a".repeat(60);
  assert.equal(matchGlob(p, evil), false);
  assert.equal(matchGlob(p, `${evil}b`), true);
});

test("handles Unicode code points in literals and character ranges", () => {
  const p = mustCompile("résumé-[α-ω].pdf");
  assert.equal(matchGlob(p, "docs/résumé-β.pdf"), true);
  assert.equal(matchGlob(p, "docs/résumé-a.pdf"), false);
});

test("normalizes leading and trailing slashes in candidate paths", () => {
  const p = mustCompile("/src/*.ts");
  assert.equal(matchGlob(p, "/src/index.ts"), true);
  assert.equal(matchGlob(p, "src/index.ts"), true);
  assert.equal(matchGlob(p, "/"), false);
});
