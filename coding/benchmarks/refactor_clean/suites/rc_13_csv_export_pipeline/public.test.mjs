import test from "node:test";
import assert from "node:assert/strict";
import { exportCsv, formatCsvRow, sanitizeCsvCell } from "./src/index.ts";

test("exports basic RFC-4180 CSV with CRLF and headers", () => {
  const result = exportCsv(
    [
      { id: 1, name: "Alice, Jr.", note: 'Says "hi"' },
      { id: 2, name: "Bob", note: "line1\nline2" },
    ],
    [
      { key: "id", header: "ID" },
      { key: "name", header: "Name" },
      { key: "note", header: "Note" },
    ],
  );
  assert.equal(result.rowCount, 2);
  assert.equal(result.columnCount, 3);
  assert.equal(
    result.content,
    'ID,Name,Note\r\n1,"Alice, Jr.","Says ""hi"""\r\n2,Bob,"line1\nline2"',
  );
});

test("sanitizes string formula prefixes while keeping numeric negatives unprefixed", () => {
  assert.equal(sanitizeCsvCell("=SUM(A1:A5)"), "'=SUM(A1:A5)");
  assert.equal(sanitizeCsvCell("+cmd|' /C calc'!A0"), "'+cmd|' /C calc'!A0");
  assert.equal(sanitizeCsvCell("-1+1"), "'-1+1");
  assert.equal(sanitizeCsvCell("@SUM(1,2)"), "'@SUM(1,2)");
  assert.equal(sanitizeCsvCell(-42.5), "-42.5");
  assert.equal(sanitizeCsvCell(-100n), "-100");
});

test("formatCsvRow supports custom delimiter and quoteAll", () => {
  const row = formatCsvRow(["alpha", 42, true, null], {
    delimiter: ";",
    quoteAll: true,
    nullValue: "N/A",
  });
  assert.equal(row, '"alpha";"42";"true";"N/A"');
});

test("supports BOM, LF line endings, and trailing newline", () => {
  const res = exportCsv([{ a: "ok" }], [{ key: "a", header: "A" }], {
    includeBom: true,
    lineEnding: "\n",
    trailingNewline: true,
  });
  assert.equal(res.content, "\uFEFFA\nok\n");
});
