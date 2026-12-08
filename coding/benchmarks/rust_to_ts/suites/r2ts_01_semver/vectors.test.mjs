import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { parseSemver, formatSemver, compareSemver, parseReq, matchesReq } = await import(target);

function mustParse(s) {
  const res = parseSemver(s);
  if (!res.ok) assert.fail(`expected ok for ${s}, got error ${String(res.error)}`);
  return res.value;
}

function mustReq(s) {
  const res = parseReq(s);
  if (!res.ok) assert.fail(`expected ok req for ${s}, got error ${String(res.error)}`);
  return res.value;
}

test("parses basic semver and round-trips", () => {
  const v = mustParse("1.2.3");
  assert.deepEqual(v, { major: 1n, minor: 2n, patch: 3n, pre: [], build: [] });
  assert.equal(formatSemver(v), "1.2.3");
});

test("parses pre-release and build metadata including leading zeros in build", () => {
  const v = mustParse("1.0.0-alpha.1.0a-b+001.exp.sha-5114f85");
  assert.deepEqual(v.pre, [
    { kind: "AlphaNumeric", value: "alpha" },
    { kind: "Numeric", value: 1n },
    { kind: "AlphaNumeric", value: "0a-b" },
  ]);
  assert.deepEqual(v.build, ["001", "exp", "sha-5114f85"]);
  assert.equal(formatSemver(v), "1.0.0-alpha.1.0a-b+001.exp.sha-5114f85");
});

test("rejects empty input and v prefix", () => {
  assert.deepEqual(parseSemver(""), { ok: false, error: "Empty" });
  assert.deepEqual(parseSemver("v1.2.3"), { ok: false, error: "InvalidCore" });
  assert.deepEqual(parseSemver("1.2"), { ok: false, error: "InvalidCore" });
  assert.deepEqual(parseSemver("1.2.3.4"), { ok: false, error: "InvalidCore" });
});

test("rejects leading zeros in core and numeric prerelease identifiers", () => {
  assert.deepEqual(parseSemver("01.2.3"), { ok: false, error: "LeadingZero" });
  assert.deepEqual(parseSemver("1.02.3"), { ok: false, error: "LeadingZero" });
  assert.deepEqual(parseSemver("1.2.03"), { ok: false, error: "LeadingZero" });
  assert.deepEqual(parseSemver("1.2.3-01"), { ok: false, error: "LeadingZero" });
  assert.equal(parseSemver("0.0.0-0").ok, true);
});

test("enforces exact u64 max boundary and rejects overflow", () => {
  const max = mustParse("18446744073709551615.0.0-18446744073709551615");
  assert.equal(max.major, 18446744073709551615n);
  assert.deepEqual(parseSemver("18446744073709551616.0.0"), { ok: false, error: "NumberOverflow" });
  assert.deepEqual(parseSemver("1.0.0-18446744073709551616"), { ok: false, error: "NumberOverflow" });
});

test("rejects empty or invalid prerelease and build segments", () => {
  assert.deepEqual(parseSemver("1.2.3-"), { ok: false, error: "EmptyPreRelease" });
  assert.deepEqual(parseSemver("1.2.3-alpha..1"), { ok: false, error: "InvalidPreRelease" });
  assert.deepEqual(parseSemver("1.2.3-alpha_1"), { ok: false, error: "InvalidPreRelease" });
  assert.deepEqual(parseSemver("1.2.3+"), { ok: false, error: "EmptyBuild" });
  assert.deepEqual(parseSemver("1.2.3+build..1"), { ok: false, error: "InvalidBuild" });
  assert.deepEqual(parseSemver("1.2.3+build$1"), { ok: false, error: "InvalidBuild" });
});

test("SemVer 2.0 prerelease precedence chain", () => {
  const chain = [
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
  ].map(mustParse);
  for (let i = 0; i < chain.length - 1; i += 1) {
    assert.equal(compareSemver(chain[i], chain[i + 1]), -1);
    assert.equal(compareSemver(chain[i + 1], chain[i]), 1);
  }
});

test("numeric prerelease identifier always precedes alphanumeric and uses ASCII order", () => {
  assert.equal(compareSemver(mustParse("1.0.0-99"), mustParse("1.0.0-A")), -1);
  assert.equal(compareSemver(mustParse("1.0.0-Z"), mustParse("1.0.0-a")), -1);
  assert.equal(compareSemver(mustParse("1.0.0--"), mustParse("1.0.0-0a")), -1);
});

test("build metadata is ignored during precedence comparison", () => {
  assert.equal(compareSemver(mustParse("1.2.3+abc"), mustParse("1.2.3+xyz")), 0);
  assert.equal(compareSemver(mustParse("1.2.3-rc.1+001"), mustParse("1.2.3-rc.1+999")), 0);
});

test("caret range semantics for major>0, major=0 minor>0, and 0.0.x", () => {
  const r1 = mustReq("^1.2.3");
  assert.equal(matchesReq(mustParse("1.2.3"), r1), true);
  assert.equal(matchesReq(mustParse("1.9.9"), r1), true);
  assert.equal(matchesReq(mustParse("2.0.0"), r1), false);
  assert.equal(matchesReq(mustParse("1.2.2"), r1), false);

  const r2 = mustReq("^0.2.3");
  assert.equal(matchesReq(mustParse("0.2.3"), r2), true);
  assert.equal(matchesReq(mustParse("0.2.9"), r2), true);
  assert.equal(matchesReq(mustParse("0.3.0"), r2), false);

  const r3 = mustReq("^0.0.3");
  assert.equal(matchesReq(mustParse("0.0.3"), r3), true);
  assert.equal(matchesReq(mustParse("0.0.4"), r3), false);
  assert.equal(matchesReq(mustParse("0.0.2"), r3), false);
});

test("tilde range semantics", () => {
  const r = mustReq("~0.2.1");
  assert.equal(matchesReq(mustParse("0.2.1"), r), true);
  assert.equal(matchesReq(mustParse("0.2.99"), r), true);
  assert.equal(matchesReq(mustParse("0.3.0"), r), false);
  assert.equal(matchesReq(mustParse("0.2.0"), r), false);
});

test("prerelease opt-in rule requires matching core tuple in comparator group", () => {
  const r1 = mustReq("^1.2.3");
  assert.equal(matchesReq(mustParse("1.2.4-alpha.1"), r1), false);
  assert.equal(matchesReq(mustParse("1.3.0-beta.1"), r1), false);

  const r2 = mustReq("^1.2.3-alpha.1");
  assert.equal(matchesReq(mustParse("1.2.3-alpha.2"), r2), true);
  assert.equal(matchesReq(mustParse("1.2.3-beta.0"), r2), true);
  assert.equal(matchesReq(mustParse("1.2.3"), r2), true);
  assert.equal(matchesReq(mustParse("1.2.4-alpha.1"), r2), false);
  assert.equal(matchesReq(mustParse("1.2.4"), r2), true);
});

test("compound AND and OR version requirements", () => {
  const r = mustReq(">=1.0.0, <2.0.0 || >=3.1.0, <=3.2.0");
  assert.equal(matchesReq(mustParse("1.5.0"), r), true);
  assert.equal(matchesReq(mustParse("2.0.0"), r), false);
  assert.equal(matchesReq(mustParse("3.0.9"), r), false);
  assert.equal(matchesReq(mustParse("3.1.0"), r), true);
  assert.equal(matchesReq(mustParse("3.2.0"), r), true);
  assert.equal(matchesReq(mustParse("3.2.1"), r), false);
});

test("caret and tilde at u64::MAX do not overflow", () => {
  const rCaret = mustReq("^18446744073709551615.0.0");
  assert.equal(matchesReq(mustParse("18446744073709551615.99.99"), rCaret), true);
  const rTilde = mustReq("~18446744073709551615.18446744073709551615.0");
  assert.equal(matchesReq(mustParse("18446744073709551615.18446744073709551615.5"), rTilde), true);
});

test("rejects malformed range strings", () => {
  assert.deepEqual(parseReq(""), { ok: false, error: "InvalidRange" });
  assert.deepEqual(parseReq("^1.0.0 || "), { ok: false, error: "InvalidRange" });
  assert.deepEqual(parseReq(">=1.0.0, "), { ok: false, error: "InvalidRange" });
  assert.deepEqual(parseReq("|| ^1.0.0"), { ok: false, error: "InvalidRange" });
});

test("exact and strict inequality operators", () => {
  assert.equal(matchesReq(mustParse("1.2.3+build1"), mustReq("=1.2.3")), true);
  assert.equal(matchesReq(mustParse("1.2.3"), mustReq(">1.2.3")), false);
  assert.equal(matchesReq(mustParse("1.2.4"), mustReq(">1.2.3")), true);
  assert.equal(matchesReq(mustParse("1.2.2"), mustReq("<1.2.3")), true);
});
