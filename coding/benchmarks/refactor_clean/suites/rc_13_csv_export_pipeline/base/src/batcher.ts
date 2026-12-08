import type { CsvCellValue, CsvColumn } from "./headerBuilder.ts";

export class CsvRowBatcher {
  private readonly batchSize: number;

  public constructor(batchSize: number) {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
      throw new RangeError("batchSize must be a positive integer");
    }
    this.batchSize = batchSize;
  }

  public splitIntoBatches<T>(rows: readonly T[]): readonly (readonly T[])[] {
    const batches: T[][] = [];
    for (let i = 0; i < rows.length; i += this.batchSize) {
      batches.push(rows.slice(i, i + this.batchSize));
    }
    return batches;
  }

  public extractCellValue(row: Readonly<Record<string, unknown>>, column: CsvColumn): CsvCellValue {
    const raw: unknown = Object.hasOwn(row, column.key) ? row[column.key] : undefined;
    if (column.format !== undefined) {
      return column.format(raw, row);
    }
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
  }
}
