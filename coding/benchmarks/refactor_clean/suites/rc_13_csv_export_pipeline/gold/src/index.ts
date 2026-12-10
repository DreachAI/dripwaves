export type CsvCellValue = string | number | bigint | boolean | Date | null | undefined;

export interface CsvColumn {
  readonly key: string;
  readonly header: string;
  readonly format?: (value: unknown, row: Readonly<Record<string, unknown>>) => CsvCellValue;
}

export interface CsvExportOptions {
  readonly delimiter?: string;
  readonly lineEnding?: "\r\n" | "\n";
  readonly includeHeader?: boolean;
  readonly includeBom?: boolean;
  readonly quoteAll?: boolean;
  readonly preventFormulaInjection?: boolean;
  readonly nullValue?: string;
  readonly trailingNewline?: boolean;
  readonly batchSize?: number;
}

export interface CsvExportResult {
  readonly content: string;
  readonly rowCount: number;
  readonly columnCount: number;
}

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

const checkDelimiter = (delimiter: string): string => {
  if (delimiter.length !== 1 || delimiter === '"' || delimiter === "\r" || delimiter === "\n") {
    throw new RangeError("CSV delimiter must be a single character other than quote or newline");
  }
  return delimiter;
};

export function sanitizeCsvCell(
  value: CsvCellValue,
  options?: Pick<CsvExportOptions, "preventFormulaInjection" | "nullValue">,
): string {
  if (value === null || value === undefined) return options?.nullValue ?? "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new RangeError(`CSV cell cannot serialize non-finite number: ${String(value)}`);
    return Object.is(value, -0) ? "0" : String(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new RangeError("CSV cell cannot serialize invalid Date");
    return value.toISOString();
  }
  const prevent = options?.preventFormulaInjection ?? true;
  return prevent && FORMULA_PREFIX.test(value) ? `'${value}` : value;
}

const escapeField = (field: string, delimiter: string, quoteAll: boolean): string =>
  quoteAll || field.includes(delimiter) || field.includes('"') || field.includes("\r") || field.includes("\n")
    ? `"${field.replace(/"/g, '""')}"`
    : field;

export function formatCsvRow(
  cells: readonly CsvCellValue[],
  options?: Pick<CsvExportOptions, "delimiter" | "quoteAll" | "preventFormulaInjection" | "nullValue">,
): string {
  const delimiter = checkDelimiter(options?.delimiter ?? ",");
  const quoteAll = options?.quoteAll ?? false;
  return cells.map((cell) => escapeField(sanitizeCsvCell(cell, options), delimiter, quoteAll)).join(delimiter);
}

const resolveCell = (row: Readonly<Record<string, unknown>>, col: CsvColumn): CsvCellValue => {
  const raw: unknown = Object.hasOwn(row, col.key) ? row[col.key] : undefined;
  if (col.format !== undefined) return col.format(raw, row);
  if (
    raw === null ||
    raw === undefined ||
    typeof raw === "string" ||
    typeof raw === "number" ||
    typeof raw === "bigint" ||
    typeof raw === "boolean" ||
    raw instanceof Date
  ) {
    return raw;
  }
  return JSON.stringify(raw);
};

export function exportCsv(
  rows: readonly Readonly<Record<string, unknown>>[],
  columns: readonly CsvColumn[],
  options?: CsvExportOptions,
): CsvExportResult {
  if (columns.length === 0) throw new RangeError("At least one CSV column is required");
  const seen = new Set<string>();
  for (const col of columns) {
    if (!col.key) throw new RangeError("Column key must be non-empty");
    if (seen.has(col.key)) throw new RangeError(`Duplicate column key: ${col.key}`);
    seen.add(col.key);
  }
  const batchSize = options?.batchSize ?? 100;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new RangeError("batchSize must be a positive integer");
  const delimiter = checkDelimiter(options?.delimiter ?? ",");
  const lineEnding = options?.lineEnding ?? "\r\n";
  const rowOpts = {
    delimiter,
    quoteAll: options?.quoteAll ?? false,
    preventFormulaInjection: options?.preventFormulaInjection ?? true,
    nullValue: options?.nullValue ?? "",
  };

  const lines: string[] = [];
  if (options?.includeHeader ?? true) lines.push(formatCsvRow(columns.map((c) => c.header), rowOpts));
  for (const row of rows) lines.push(formatCsvRow(columns.map((c) => resolveCell(row, c)), rowOpts));

  const prefix = options?.includeBom ? "\uFEFF" : "";
  const body = lines.length === 0 ? "" : lines.join(lineEnding) + (options?.trailingNewline ? lineEnding : "");
  return { content: `${prefix}${body}`, rowCount: rows.length, columnCount: columns.length };
}
