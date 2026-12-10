import test from "node:test";
import assert from "node:assert/strict";
import { exportCsv, formatCsvRow, sanitizeCsvCell } from "./src/index.ts";

test("protects against tab and carriage-return formula triggers and quotes CR properly", () => {
  assert.equal(sanitizeCsvCell("\t=1+1"), "'\t=1+1");
  assert.equal(sanitizeCsvCell("\r=1+1"), "'\r=1+1");
  assert.equal(formatCsvRow(["\r=1"]), '"\'\r=1"');
  assert.equal(sanitizeCsvCell("=1+1", { preventFormulaInjection: false }), "=1+1");
});

test("handles -0, Date, nested objects, custom formatters, and prototype isolation", () => {
  const proto = { secret: "from-proto" };
  const row = Object.create(proto);
  row.amount = -0;
  row.when = new Date("2026-03-04T05:06:07.890Z");
  row.extra = { k: "v" };

  const res = exportCsv(
    [row],
    [
      { key: "amount", header: "Amount" },
      { key: "when", header: "When" },
      { key: "extra", header: "Extra" },
      { key: "secret", header: "Secret" },
      { key: "computed", header: "=Header", format: (_v, r) => `${String(r.amount)}!` },
    ],
    { includeHeader: true, nullValue: "-" },
  );
  assert.equal(
    res.content,
    'Amount,When,Extra,Secret,\'=Header\r\n0,2026-03-04T05:06:07.890Z,"{""k"":""v""}",-,0!',
  );
});

test("empty rows with includeHeader false returns BOM-only or empty string without trailing newline", () => {
  assert.equal(
    exportCsv([], [{ key: "a", header: "A" }], { includeHeader: false, trailingNewline: true }).content,
    "",
  );
  assert.equal(
    exportCsv([], [{ key: "a", header: "A" }], { includeHeader: false, includeBom: true, trailingNewline: true }).content,
    "\uFEFF",
  );
});

test("validates delimiter, columns, batchSize, non-finite numbers, and invalid Date", () => {
  assert.throws(() => exportCsv([], []), RangeError);
  assert.throws(() => exportCsv([], [{ key: "", header: "A" }]), RangeError);
  assert.throws(() => exportCsv([], [{ key: "a", header: "A" }, { key: "a", header: "B" }]), RangeError);
  assert.throws(() => exportCsv([], [{ key: "a", header: "A" }], { batchSize: 0 }), RangeError);
  assert.throws(() => exportCsv([], [{ key: "a", header: "A" }], { batchSize: 1.5 }), RangeError);
  assert.throws(() => formatCsvRow(["a"], { delimiter: '""' }), RangeError);
  assert.throws(() => formatCsvRow(["a"], { delimiter: '"' }), RangeError);
  assert.throws(() => formatCsvRow(["a"], { delimiter: "\n" }), RangeError);
  assert.throws(() => sanitizeCsvCell(Number.NaN), RangeError);
  assert.throws(() => sanitizeCsvCell(Number.POSITIVE_INFINITY), RangeError);
  assert.throws(() => sanitizeCsvCell(new Date("invalid")), RangeError);
});

test("handles multi-batch exports identically regardless of batchSize", () => {
  const rows = Array.from({ length: 17 }, (_, i) => ({ id: i, label: `row-${i}` }));
  const cols = [
    { key: "id", header: "ID" },
    { key: "label", header: "Label" },
  ];
  const smallBatch = exportCsv(rows, cols, { batchSize: 3 });
  const largeBatch = exportCsv(rows, cols, { batchSize: 50 });
  assert.deepEqual(smallBatch, largeBatch);
  assert.equal(smallBatch.rowCount, 17);
});
