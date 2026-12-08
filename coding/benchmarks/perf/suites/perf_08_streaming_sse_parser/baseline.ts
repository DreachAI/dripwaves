export interface SseEvent {
  readonly event: string;
  readonly data: string;
  readonly id: string | null;
  readonly retry: number | null;
}

/**
 * Naive streaming SSE parser that concatenates decoded chunks, splits into a
 * line array via regex, and consumes lines via Array.prototype.shift() while
 * parsing fields with regexes.
 */
export class SseParser {
  private textBuf = "";
  private bomHandled = false;
  private eventType = "";
  private dataLines: string[] = [];
  private lastId: string | null = null;
  private retryMs: number | null = null;
  private readonly decoder = new TextDecoder("utf-8", { ignoreBOM: false });

  private processLine(line: string, out: SseEvent[]): void {
    if (line.length === 0) {
      if (this.dataLines.length > 0) {
        out.push({
          event: this.eventType.length > 0 ? this.eventType : "message",
          data: this.dataLines.join("\n"),
          id: this.lastId,
          retry: this.retryMs,
        });
      }
      this.eventType = "";
      this.dataLines = [];
      this.lastId = null;
      this.retryMs = null;
      return;
    }

    if (line.startsWith(":")) return;

    const m = /^([^:]*)(?:: ?(.*))?$/.exec(line);
    if (m === null) return;
    const field = m[1];
    const value = m[2] ?? "";

    if (field === "data") {
      this.dataLines.push(value);
    } else if (field === "event") {
      this.eventType = value;
    } else if (field === "id") {
      if (!value.includes("\0")) this.lastId = value;
    } else if (field === "retry") {
      if (/^\d+$/.test(value)) {
        this.retryMs = Number.parseInt(value, 10);
      }
    }
  }

  push(chunk: Uint8Array): SseEvent[] {
    if (chunk.length === 0) return [];
    const decoded = this.decoder.decode(chunk, { stream: true });
    this.textBuf = this.textBuf + decoded;

    if (!this.bomHandled && this.textBuf.length > 0) {
      if (this.textBuf.charCodeAt(0) === 0xfeff) {
        this.textBuf = this.textBuf.slice(1);
      }
      this.bomHandled = true;
    }

    const out: SseEvent[] = [];
    // Keep trailing lone \r in buffer in case \n arrives in next chunk
    let holdCR = false;
    let work = this.textBuf;
    if (work.endsWith("\r")) {
      holdCR = true;
      work = work.slice(0, -1);
    }

    // Naive repeated split-and-rejoin / splice consumption on every line
    const parts = work.split(/\r\n|\n|\r/);
    const tail = parts.pop() ?? "";
    this.textBuf = holdCR ? tail + "\r" : tail;

    while (parts.length > 0) {
      const [line] = parts.splice(0, 1);
      this.processLine(line, out);
    }

    return out;
  }

  flush(): SseEvent[] {
    const out: SseEvent[] = [];
    const tail = this.decoder.decode();
    if (tail.length > 0) {
      this.textBuf += tail;
    }
    if (!this.bomHandled && this.textBuf.length > 0) {
      if (this.textBuf.charCodeAt(0) === 0xfeff) {
        this.textBuf = this.textBuf.slice(1);
      }
      this.bomHandled = true;
    }
    if (this.textBuf.length > 0) {
      const lines = this.textBuf.split(/\r\n|\n|\r/);
      for (let i = 0; i < lines.length; i++) {
        this.processLine(lines[i], out);
      }
      this.textBuf = "";
    }
    if (this.dataLines.length > 0) {
      this.processLine("", out);
    }
    return out;
  }
}

export function parseSseStream(chunks: readonly Uint8Array[]): SseEvent[] {
  const parser = new SseParser();
  const out: SseEvent[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const events = parser.push(chunks[i]);
    for (let j = 0; j < events.length; j++) {
      out.push(events[j]);
    }
  }
  const tail = parser.flush();
  for (let i = 0; i < tail.length; i++) {
    out.push(tail[i]);
  }
  return out;
}
