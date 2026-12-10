import { CsvRowBatcher } from "./batcher.ts";
import { CsvFieldEscaper, FormulaSanitizer } from "./escaper.ts";
import {
  CsvHeaderBuilder,
  type CsvCellValue,
  type CsvColumn,
  type CsvExportOptions,
  type CsvExportResult,
} from "./headerBuilder.ts";
import { CsvDocumentWriter } from "./writer.ts";

export type { CsvCellValue, CsvColumn, CsvExportOptions, CsvExportResult };

class CsvExportPipeline {
  private readonly options: Required<CsvExportOptions>;

  public constructor(options?: CsvExportOptions) {
    this.options = {
      delimiter: options?.delimiter ?? ",",
      lineEnding: options?.lineEnding ?? "\r\n",
      includeHeader: options?.includeHeader ?? true,
      includeBom: options?.includeBom ?? false,
      quoteAll: options?.quoteAll ?? false,
      preventFormulaInjection: options?.preventFormulaInjection ?? true,
      nullValue: options?.nullValue ?? "",
      trailingNewline: options?.trailingNewline ?? false,
      batchSize: options?.batchSize ?? 100,
    };
  }

  public run(
    rows: readonly Readonly<Record<string, unknown>>[],
    columns: readonly CsvColumn[],
  ): CsvExportResult {
    const headerBuilder = new CsvHeaderBuilder(columns);
    headerBuilder.validateColumns();
    const sanitizer = new FormulaSanitizer(this.options.preventFormulaInjection);
    const escaper = new CsvFieldEscaper(this.options.delimiter, this.options.quoteAll);
    const batcher = new CsvRowBatcher(this.options.batchSize);
    const writer = new CsvDocumentWriter(
      this.options.lineEnding,
      this.options.includeBom,
      this.options.trailingNewline,
    );

    if (this.options.includeHeader) {
      const headerCells = headerBuilder
        .getHeaders()
        .map((h) => escaper.escape(sanitizer.sanitize(h, this.options.nullValue)));
      writer.appendLine(headerCells.join(this.options.delimiter));
    }

    const batches = batcher.splitIntoBatches(rows);
    for (const batch of batches) {
      const batchLines: string[] = [];
      for (const row of batch) {
        const formattedCells = columns.map((column) => {
          const val = batcher.extractCellValue(row, column);
          return escaper.escape(sanitizer.sanitize(val, this.options.nullValue));
        });
        batchLines.push(formattedCells.join(this.options.delimiter));
      }
      writer.appendBatch(batchLines);
    }

    return {
      content: writer.finalize(),
      rowCount: rows.length,
      columnCount: columns.length,
    };
  }
}

export function sanitizeCsvCell(
  value: CsvCellValue,
  options?: Pick<CsvExportOptions, "preventFormulaInjection" | "nullValue">,
): string {
  const sanitizer = new FormulaSanitizer(options?.preventFormulaInjection ?? true);
  return sanitizer.sanitize(value, options?.nullValue ?? "");
}

export function formatCsvRow(
  cells: readonly CsvCellValue[],
  options?: Pick<CsvExportOptions, "delimiter" | "quoteAll" | "preventFormulaInjection" | "nullValue">,
): string {
  const delimiter = options?.delimiter ?? ",";
  const sanitizer = new FormulaSanitizer(options?.preventFormulaInjection ?? true);
  const escaper = new CsvFieldEscaper(delimiter, options?.quoteAll ?? false);
  const nullValue = options?.nullValue ?? "";
  return cells.map((cell) => escaper.escape(sanitizer.sanitize(cell, nullValue))).join(delimiter);
}

export function exportCsv(
  rows: readonly Readonly<Record<string, unknown>>[],
  columns: readonly CsvColumn[],
  options?: CsvExportOptions,
): CsvExportResult {
  return new CsvExportPipeline(options).run(rows, columns);
}
