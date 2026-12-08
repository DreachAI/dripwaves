import type { CsvCellValue } from "./headerBuilder.ts";

const FORMULA_TRIGGERS = new Set(["=", "+", "-", "@", "\t", "\r"]);

export class FormulaSanitizer {
  private readonly enabled: boolean;

  public constructor(enabled: boolean) {
    this.enabled = enabled;
  }

  public sanitize(raw: CsvCellValue, nullValue: string): string {
    if (raw === null || raw === undefined) {
      return nullValue;
    }
    if (typeof raw === "number") {
      if (!Number.isFinite(raw)) {
        throw new RangeError(`CSV cell cannot serialize non-finite number: ${String(raw)}`);
      }
      return Object.is(raw, -0) ? "0" : String(raw);
    }
    if (typeof raw === "bigint") {
      return raw.toString();
    }
    if (typeof raw === "boolean") {
      return raw ? "true" : "false";
    }
    if (raw instanceof Date) {
      if (Number.isNaN(raw.getTime())) {
        throw new RangeError("CSV cell cannot serialize invalid Date");
      }
      return raw.toISOString();
    }
    const text = raw;
    if (this.enabled && text.length > 0) {
      const first = text[0];
      if (first !== undefined && FORMULA_TRIGGERS.has(first)) {
        return `'${text}`;
      }
    }
    return text;
  }
}

export class CsvFieldEscaper {
  private readonly delimiter: string;
  private readonly quoteAll: boolean;

  public constructor(delimiter: string, quoteAll: boolean) {
    if (delimiter.length !== 1 || delimiter === '"' || delimiter === "\r" || delimiter === "\n") {
      throw new RangeError("CSV delimiter must be a single character other than quote or newline");
    }
    this.delimiter = delimiter;
    this.quoteAll = quoteAll;
  }

  public escape(field: string): string {
    const needsQuotes =
      this.quoteAll ||
      field.includes(this.delimiter) ||
      field.includes('"') ||
      field.includes("\r") ||
      field.includes("\n");
    if (!needsQuotes) {
      return field;
    }
    return `"${field.replace(/"/g, '""')}"`;
  }
}
