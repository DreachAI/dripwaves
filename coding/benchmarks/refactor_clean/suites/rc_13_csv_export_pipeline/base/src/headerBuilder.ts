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

export class CsvHeaderBuilder {
  private readonly columns: readonly CsvColumn[];

  public constructor(columns: readonly CsvColumn[]) {
    this.columns = columns;
  }

  public validateColumns(): void {
    if (this.columns.length === 0) {
      throw new RangeError("At least one CSV column is required");
    }
    const seen = new Set<string>();
    for (const column of this.columns) {
      if (column.key.length === 0) {
        throw new RangeError("Column key must be non-empty");
      }
      if (seen.has(column.key)) {
        throw new RangeError(`Duplicate column key: ${column.key}`);
      }
      seen.add(column.key);
    }
  }

  public getHeaders(): readonly string[] {
    return this.columns.map((col) => col.header);
  }
}
