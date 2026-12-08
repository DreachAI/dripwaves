/**
 * Single-pass charCodeAt + slice RFC-4180 CSV state-machine parser.
 * Zero upfront CRLF rewrite and zero char-by-char string concatenation.
 */
export function parseCsv(input: string): string[][] {
  const len = input.length;
  if (len === 0) return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let pos = 0;

  while (pos < len) {
    const ch = input.charCodeAt(pos);

    if (ch === 34) {
      // Quoted field
      pos++; // skip opening quote
      let segStart = pos;
      let parts: string[] | null = null;
      let closed = false;

      while (pos < len) {
        const nextQuote = input.indexOf('"', pos);
        if (nextQuote === -1) {
          pos = len;
          break;
        }
        if (nextQuote + 1 < len && input.charCodeAt(nextQuote + 1) === 34) {
          // Escaped "" -> keep one "
          if (parts === null) {
            parts = [input.slice(segStart, nextQuote + 1)];
          } else {
            parts.push(input.slice(segStart, nextQuote + 1));
          }
          pos = nextQuote + 2;
          segStart = pos;
        } else {
          // Closing quote
          const tail = input.slice(segStart, nextQuote);
          let val = parts === null ? tail : (parts.push(tail), parts.join(""));
          if (val.indexOf("\r\n") !== -1) {
            val = val.replace(/\r\n/g, "\n");
          }
          row.push(val);
          pos = nextQuote + 1;
          closed = true;
          break;
        }
      }

      if (!closed) {
        const tail = input.slice(segStart, pos);
        let val = parts === null ? tail : (parts.push(tail), parts.join(""));
        if (val.indexOf("\r\n") !== -1) {
          val = val.replace(/\r\n/g, "\n");
        }
        row.push(val);
      }

      // Consume delimiter after closing quote
      if (pos < len) {
        const sep = input.charCodeAt(pos);
        if (sep === 44) {
          // ','
          pos++;
          if (pos === len) {
            row.push("");
            rows.push(row);
            row = [];
          }
        } else if (sep === 10) {
          // '\n'
          pos++;
          rows.push(row);
          row = [];
        } else if (sep === 13 && pos + 1 < len && input.charCodeAt(pos + 1) === 10) {
          // '\r\n'
          pos += 2;
          rows.push(row);
          row = [];
        } else {
          // Fallback: trailing chars after quote until next comma or newline
          const extraStart = pos;
          while (pos < len) {
            const c2 = input.charCodeAt(pos);
            if (c2 === 44 || c2 === 10 || (c2 === 13 && pos + 1 < len && input.charCodeAt(pos + 1) === 10)) {
              break;
            }
            pos++;
          }
          if (pos > extraStart) {
            row[row.length - 1] += input.slice(extraStart, pos);
          }
          if (pos < len) {
            const c2 = input.charCodeAt(pos);
            if (c2 === 44) {
              pos++;
              if (pos === len) {
                row.push("");
                rows.push(row);
                row = [];
              }
            } else if (c2 === 10) {
              pos++;
              rows.push(row);
              row = [];
            } else {
              pos += 2;
              rows.push(row);
              row = [];
            }
          }
        }
      }
    } else {
      // Unquoted field fast path
      const start = pos;
      while (pos < len) {
        const c = input.charCodeAt(pos);
        if (c === 44) {
          // ','
          row.push(input.slice(start, pos));
          pos++;
          if (pos === len) {
            row.push("");
            rows.push(row);
            row = [];
          }
          break;
        }
        if (c === 10) {
          // '\n'
          row.push(input.slice(start, pos));
          rows.push(row);
          row = [];
          pos++;
          break;
        }
        if (c === 13 && pos + 1 < len && input.charCodeAt(pos + 1) === 10) {
          // '\r\n'
          row.push(input.slice(start, pos));
          rows.push(row);
          row = [];
          pos += 2;
          break;
        }
        pos++;
      }
      if (pos === len && start < len) {
        // Reached EOF without delimiter inside loop
        const lastCh = input.charCodeAt(len - 1);
        if (lastCh !== 44 && lastCh !== 10) {
          row.push(input.slice(start, len));
          rows.push(row);
          row = [];
        }
      }
    }
  }

  if (row.length > 0) {
    rows.push(row);
  }

  return rows;
}
