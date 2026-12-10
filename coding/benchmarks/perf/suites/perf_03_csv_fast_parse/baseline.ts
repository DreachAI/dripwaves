/**
 * Naive split + regex RFC-4180 CSV parser supporting quoted fields,
 * escaped quotes (""), embedded commas/newlines, and LF/CRLF line endings.
 */
export function parseCsv(input: string): string[][] {
  if (input.length === 0) return [];

  const normalized = input.replace(/\r\n/g, "\n");
  // Split into logical CSV records respecting quoted newlines
  const recordStrings: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === "\n" && !inQuotes) {
      recordStrings.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    recordStrings.push(current);
  }

  // Parse each record's cells via regex match + quote unescaping
  const cellRegex = /(?:"((?:[^"]|"")*)"|([^,]*))(?:,|$)/g;
  return recordStrings.map((line) => {
    const cells: string[] = [];
    let pos = 0;
    while (pos <= line.length) {
      cellRegex.lastIndex = pos;
      const m = cellRegex.exec(line);
      if (m === null) break;
      const val = m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2];
      cells.push(val);
      pos = cellRegex.lastIndex;
      if (pos === line.length) {
        if (line.endsWith(",")) {
          cells.push("");
        }
        break;
      }
    }
    return cells;
  });
}
