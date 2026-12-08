import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { diffLines, formatUnifiedDiff, parseUnifiedDiff, applyUnifiedDiff } = await import(target);

function roundTrip(oldText, newText, ctx = 3) {
  const diff = diffLines(oldText, newText, ctx);
  const formatted = formatUnifiedDiff(diff, "a/file.txt", "b/file.txt");
  const parsed = parseUnifiedDiff(formatted);
  assert.equal(parsed.ok, true, `parse failed: ${JSON.stringify(parsed)}\n${formatted}`);
  const applied = applyUnifiedDiff(oldText, parsed.value);
  assert.equal(applied.ok, true, `apply failed: ${JSON.stringify(applied)}\n${formatted}`);
  assert.equal(applied.value, newText);
  return { diff, formatted };
}

test("identical texts produce empty diff and empty formatted string", () => {
  const { diff, formatted } = roundTrip("alpha\nbeta\n", "alpha\nbeta\n");
  assert.equal(diff.hunks.length, 0);
  assert.equal(formatted, "");
});

test("single line replacement generates minimal hunk and round-trips", () => {
  const { diff, formatted } = roundTrip("a\nb\nc\n", "a\nB\nc\n", 1);
  assert.equal(diff.hunks.length, 1);
  assert.ok(formatted.includes("@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n"));
});

test("separates distant changes into distinct hunks and merges close changes", () => {
  const oldLines = Array.from({ length: 20 }, (_, i) => `line${i + 1}`);
  const newLines = [...oldLines];
  newLines[1] = "CHANGED_2";
  newLines[18] = "CHANGED_19";
  const { diff } = roundTrip(`${oldLines.join("\n")}\n`, `${newLines.join("\n")}\n`, 2);
  assert.equal(diff.hunks.length, 2);

  // With context=10 they merge into a single hunk
  const { diff: merged } = roundTrip(`${oldLines.join("\n")}\n`, `${newLines.join("\n")}\n`, 10);
  assert.equal(merged.hunks.length, 1);
});

test("empty file to populated file and populated file to empty file", () => {
  const { diff: add } = roundTrip("", "hello\nworld\n");
  assert.equal(add.hunks[0].oldStart, 0);
  assert.equal(add.hunks[0].oldCount, 0);
  assert.equal(add.hunks[0].newStart, 1);
  assert.equal(add.hunks[0].newCount, 2);

  const { diff: del } = roundTrip("hello\nworld\n", "");
  assert.equal(del.hunks[0].oldStart, 1);
  assert.equal(del.hunks[0].oldCount, 2);
  assert.equal(del.hunks[0].newStart, 0);
  assert.equal(del.hunks[0].newCount, 0);
});

test("preserves missing trailing newline on old, new, or both files", () => {
  roundTrip("a\nb", "a\nb\n");
  roundTrip("a\nb\n", "a\nb");
  roundTrip("a\nb", "a\nB");
  roundTrip("", "no-newline");
  roundTrip("no-newline", "");
});

test("only trailing newline removal emits No newline marker and round-trips", () => {
  const { formatted } = roundTrip("only\n", "only");
  assert.ok(formatted.includes("\\ No newline at end of file"));
});

test("zero-context diff round-trips accurately on insertions and deletions", () => {
  roundTrip("1\n2\n3\n4\n5\n", "1\n2\n2.5\n3\n5\n6\n", 0);
});

test("detects context mismatch with exact hunkIndex and 1-based line number", () => {
  const diff = diffLines("a\nb\nc\n", "a\nB\nc\n", 1);
  const res = applyUnifiedDiff("a\nWRONG\nc\n", diff);
  assert.deepEqual(res, {
    ok: false,
    error: { code: "ContextMismatch", hunkIndex: 0, line: 2 },
  });
});

test("detects mismatch in second hunk and reports hunkIndex=1", () => {
  const oldLines = Array.from({ length: 12 }, (_, i) => `L${i + 1}`);
  const newLines = [...oldLines];
  newLines[0] = "X1";
  newLines[11] = "X12";
  const diff = diffLines(`${oldLines.join("\n")}\n`, `${newLines.join("\n")}\n`, 1);
  assert.equal(diff.hunks.length, 2);

  const drifted = [...oldLines];
  drifted[10] = "DRIFT";
  const res = applyUnifiedDiff(`${drifted.join("\n")}\n`, diff);
  assert.deepEqual(res, {
    ok: false,
    error: { code: "ContextMismatch", hunkIndex: 1, line: 11 },
  });
});

test("rejects patch when file is shorter than expected (UnexpectedEof)", () => {
  const diff = diffLines("a\nb\nc\nd\n", "a\nb\nc\nD\n", 1);
  const res = applyUnifiedDiff("a\nb\n", diff);
  assert.deepEqual(res, {
    ok: false,
    error: { code: "UnexpectedEof", hunkIndex: 0, line: 3 },
  });
});

test("rejects overlapping or out-of-order hunks with HunkOutOfOrder", () => {
  const badPatch = [
    "--- a",
    "+++ b",
    "@@ -3,1 +3,1 @@",
    "-c",
    "+C",
    "@@ -2,1 +2,1 @@",
    "-b",
    "+B",
  ].join("\n");
  const parsed = parseUnifiedDiff(badPatch);
  assert.equal(parsed.ok, true);
  assert.deepEqual(applyUnifiedDiff("a\nb\nc\n", parsed.value), {
    ok: false,
    error: { code: "HunkOutOfOrder", hunkIndex: 1, line: 2 },
  });
});

test("parser rejects header/body line count mismatch", () => {
  const bad = "--- a\n+++ b\n@@ -1,3 +1,2 @@\n a\n-b\n+B\n";
  assert.deepEqual(parseUnifiedDiff(bad), {
    ok: false,
    error: { code: "LineCountMismatch", hunkIndex: 0, line: 3 },
  });
});

test("parser rejects malformed headers and unknown line prefixes", () => {
  assert.deepEqual(parseUnifiedDiff("--- a\nnot-plus\n"), {
    ok: false,
    error: { code: "InvalidHeader", hunkIndex: 0, line: 2 },
  });
  assert.deepEqual(parseUnifiedDiff("--- a\n+++ b\n@@ bad @@\n"), {
    ok: false,
    error: { code: "InvalidHeader", hunkIndex: 0, line: 3 },
  });
  assert.deepEqual(parseUnifiedDiff("--- a\n+++ b\n@@ -1,1 +1,1 @@\n?weird\n"), {
    ok: false,
    error: { code: "InvalidLinePrefix", hunkIndex: 0, line: 4 },
  });
});

test("parser accepts omitted ,1 count shorthand in hunk headers", () => {
  const patch = "--- a\n+++ b\n@@ -2 +2 @@\n-old\n+new\n";
  const parsed = parseUnifiedDiff(patch);
  assert.equal(parsed.ok, true);
  assert.deepEqual(applyUnifiedDiff("keep\nold\nend\n", parsed.value), {
    ok: true,
    value: "keep\nnew\nend\n",
  });
});

test("deterministic deletion-before-insertion ordering on complete rewrite", () => {
  const { diff } = roundTrip("old1\nold2\n", "new1\nnew2\n");
  assert.deepEqual(diff.hunks[0].lines, [
    { kind: "Delete", text: "old1" },
    { kind: "Delete", text: "old2" },
    { kind: "Insert", text: "new1" },
    { kind: "Insert", text: "new2" },
  ]);
});

test("rejects patch claiming no-trailing-newline when original file has trailing newline", () => {
  const diff = diffLines("a\nb", "a\nB", 1);
  assert.deepEqual(applyUnifiedDiff("a\nb\n", diff), {
    ok: false,
    error: { code: "ContextMismatch", hunkIndex: 0, line: 2 },
  });
});
