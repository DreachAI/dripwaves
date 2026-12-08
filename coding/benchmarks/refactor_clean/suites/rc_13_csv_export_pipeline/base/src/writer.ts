export class CsvDocumentWriter {
  private readonly lineEnding: "\r\n" | "\n";
  private readonly includeBom: boolean;
  private readonly trailingNewline: boolean;
  private readonly lines: string[] = [];

  public constructor(lineEnding: "\r\n" | "\n", includeBom: boolean, trailingNewline: boolean) {
    this.lineEnding = lineEnding;
    this.includeBom = includeBom;
    this.trailingNewline = trailingNewline;
  }

  public appendLine(line: string): void {
    this.lines.push(line);
  }

  public appendBatch(batchLines: readonly string[]): void {
    for (const line of batchLines) {
      this.lines.push(line);
    }
  }

  public finalize(): string {
    const prefix = this.includeBom ? "\uFEFF" : "";
    if (this.lines.length === 0) {
      return prefix;
    }
    const body = this.lines.join(this.lineEnding);
    return this.trailingNewline ? `${prefix}${body}${this.lineEnding}` : `${prefix}${body}`;
  }
}
