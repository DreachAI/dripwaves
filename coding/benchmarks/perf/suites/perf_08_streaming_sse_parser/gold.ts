export interface SseEvent {
  readonly event: string;
  readonly data: string;
  readonly id: string | null;
  readonly retry: number | null;
}

/**
 * Offset-cursor compacting Uint8Array SSE parser.
 * Buffers only incomplete tail bytes across chunks, decodes complete line runs
 * once per chunk, and parses with monomorphic cursor loops (zero regex, zero shift).
 */
export class SseParser {
  private buf: Uint8Array = new Uint8Array(8192);
  private readPos = 0;
  private writePos = 0;
  private bomChecked = false;
  private pendingCR = false;

  private eventType = "";
  private dataBuf = "";
  private hasData = false;
  private lastId: string | null = null;
  private retryMs = -1;

  private readonly decoder = new TextDecoder("utf-8");

  private ensureSpace(needed: number): void {
    const unread = this.writePos - this.readPos;
    if (this.buf.length - this.writePos >= needed) return;

    if (this.buf.length - unread >= needed) {
      if (unread > 0) {
        this.buf.copyWithin(0, this.readPos, this.writePos);
      }
      this.readPos = 0;
      this.writePos = unread;
      return;
    }

    let nextCap = this.buf.length << 1;
    while (nextCap < unread + needed) nextCap <<= 1;
    const nextBuf = new Uint8Array(nextCap);
    if (unread > 0) {
      nextBuf.set(this.buf.subarray(this.readPos, this.writePos), 0);
    }
    this.buf = nextBuf;
    this.readPos = 0;
    this.writePos = unread;
  }

  private dispatch(out: SseEvent[]): void {
    if (this.hasData) {
      out.push({
        event: this.eventType.length > 0 ? this.eventType : "message",
        data: this.dataBuf,
        id: this.lastId,
        retry: this.retryMs >= 0 ? this.retryMs : null,
      });
    }
    this.eventType = "";
    this.dataBuf = "";
    this.hasData = false;
    this.lastId = null;
    this.retryMs = -1;
  }

  private processLine(text: string, start: number, end: number, out: SseEvent[]): void {
    if (start === end) {
      this.dispatch(out);
      return;
    }
    const c0 = text.charCodeAt(start);
    if (c0 === 58) return; // comment ':'

    // Find first ':' within [start, end) via bounded loop (avoids scanning past end)
    let colon = -1;
    const scanLimit = start + 8 < end ? start + 8 : end;
    for (let i = start; i < scanLimit; i++) {
      if (text.charCodeAt(i) === 58) {
        colon = i;
        break;
      }
    }

    const fieldEnd = colon === -1 ? end : colon;
    const fieldLen = fieldEnd - start;
    let valStart = colon === -1 ? end : colon + 1;
    if (valStart < end && text.charCodeAt(valStart) === 32) {
      valStart++;
    }

    if (
      fieldLen === 4 &&
      c0 === 100 &&
      text.charCodeAt(start + 1) === 97 &&
      text.charCodeAt(start + 2) === 116 &&
      text.charCodeAt(start + 3) === 97
    ) {
      const val = text.slice(valStart, end);
      if (!this.hasData) {
        this.dataBuf = val;
        this.hasData = true;
      } else {
        this.dataBuf += "\n" + val;
      }
    } else if (
      fieldLen === 5 &&
      c0 === 101 &&
      text.charCodeAt(start + 1) === 118 &&
      text.charCodeAt(start + 2) === 101 &&
      text.charCodeAt(start + 3) === 110 &&
      text.charCodeAt(start + 4) === 116
    ) {
      this.eventType = text.slice(valStart, end);
    } else if (fieldLen === 2 && c0 === 105 && text.charCodeAt(start + 1) === 100) {
      const val = text.slice(valStart, end);
      if (val.indexOf("\0") === -1) {
        this.lastId = val;
      }
    } else if (
      fieldLen === 5 &&
      c0 === 114 &&
      text.charCodeAt(start + 1) === 101 &&
      text.charCodeAt(start + 2) === 116 &&
      text.charCodeAt(start + 3) === 114 &&
      text.charCodeAt(start + 4) === 121
    ) {
      if (valStart < end) {
        let num = 0;
        let ok = true;
        for (let i = valStart; i < end; i++) {
          const ch = text.charCodeAt(i);
          if (ch < 48 || ch > 57) {
            ok = false;
            break;
          }
          num = num * 10 + (ch - 48);
        }
        if (ok) this.retryMs = num;
      }
    }
  }

  private parseDecodedLines(text: string, out: SseEvent[]): void {
    const len = text.length;
    if (text.indexOf("\r") === -1) {
      // Fast LF-only path
      let pos = 0;
      while (pos < len) {
        const lf = text.indexOf("\n", pos);
        if (lf === -1) {
          this.processLine(text, pos, len, out);
          return;
        }
        this.processLine(text, pos, lf, out);
        pos = lf + 1;
      }
      return;
    }

    let pos = 0;
    let nextCr = text.indexOf("\r", 0);
    let nextLf = text.indexOf("\n", 0);
    while (pos < len) {
      if (nextLf !== -1 && nextLf < pos) nextLf = text.indexOf("\n", pos);
      if (nextCr !== -1 && nextCr < pos) nextCr = text.indexOf("\r", pos);
      if (nextLf === -1 && nextCr === -1) {
        this.processLine(text, pos, len, out);
        return;
      }
      if (nextCr !== -1 && (nextLf === -1 || nextCr < nextLf)) {
        this.processLine(text, pos, nextCr, out);
        pos = nextCr + 1 < len && text.charCodeAt(nextCr + 1) === 10 ? nextCr + 2 : nextCr + 1;
      } else {
        this.processLine(text, pos, nextLf, out);
        pos = nextLf + 1;
      }
    }
  }

  push(chunk: Uint8Array): SseEvent[] {
    if (chunk.length === 0) return [];
    const out: SseEvent[] = [];

    let src: Uint8Array;
    let start: number;
    let end: number;
    let direct = false;

    if (this.readPos === this.writePos && this.bomChecked) {
      src = chunk;
      start = 0;
      end = chunk.length;
      direct = true;
    } else {
      this.ensureSpace(chunk.length);
      this.buf.set(chunk, this.writePos);
      this.writePos += chunk.length;
      src = this.buf;
      start = this.readPos;
      end = this.writePos;
    }

    if (!this.bomChecked) {
      const avail = end - start;
      if (avail >= 3) {
        if (src[start] === 0xef && src[start + 1] === 0xbb && src[start + 2] === 0xbf) {
          start += 3;
          this.readPos = start;
        }
        this.bomChecked = true;
      } else if (avail > 0 && src[start] !== 0xef) {
        this.bomChecked = true;
      } else {
        return out;
      }
    }

    if (this.pendingCR && start < end) {
      this.pendingCR = false;
      if (src[start] === 0x0a) {
        start++;
      }
    }

    let lastTermEnd = -1;
    for (let i = end - 1; i >= start; i--) {
      const b = src[i];
      if (b === 0x0a) {
        lastTermEnd = i + 1;
        break;
      }
      if (b === 0x0d) {
        lastTermEnd = i + 1;
        if (i + 1 === end) this.pendingCR = true;
        break;
      }
    }

    if (lastTermEnd !== -1) {
      const decoded = this.decoder.decode(src.subarray(start, lastTermEnd));
      this.parseDecodedLines(decoded, out);
      start = lastTermEnd;
    }

    const rem = end - start;
    if (direct) {
      if (rem > 0) {
        this.ensureSpace(rem);
        this.buf.set(chunk.subarray(start, end), this.writePos);
        this.writePos += rem;
      }
    } else {
      if (rem === 0) {
        this.readPos = 0;
        this.writePos = 0;
      } else {
        this.readPos = start;
      }
    }

    return out;
  }

  flush(): SseEvent[] {
    const out: SseEvent[] = [];
    if (!this.bomChecked && this.writePos - this.readPos >= 3) {
      if (
        this.buf[this.readPos] === 0xef &&
        this.buf[this.readPos + 1] === 0xbb &&
        this.buf[this.readPos + 2] === 0xbf
      ) {
        this.readPos += 3;
      }
      this.bomChecked = true;
    }
    if (this.readPos < this.writePos) {
      const decoded = this.decoder.decode(this.buf.subarray(this.readPos, this.writePos));
      this.readPos = 0;
      this.writePos = 0;
      this.parseDecodedLines(decoded, out);
    }
    if (this.hasData) {
      this.dispatch(out);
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
