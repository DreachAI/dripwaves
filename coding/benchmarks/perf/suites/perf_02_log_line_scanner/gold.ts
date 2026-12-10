export type LogLevel = "ERROR" | "WARN" | "INFO" | "DEBUG";

export interface LogFilter {
  readonly service: string;
  readonly minLatencyMs: number;
  readonly levels: readonly LogLevel[];
}

export interface MatchedLogEntry {
  readonly reqId: string;
  readonly level: LogLevel;
  readonly latencyMs: number;
  readonly status: number;
}

export interface LogScanResult {
  readonly totalLines: number;
  readonly matchedCount: number;
  readonly errorCount: number;
  readonly totalLatencyMs: number;
  readonly maxLatencyMs: number;
  readonly entries: MatchedLogEntry[];
}

function isWordChar(c: number): boolean {
  return (
    (c >= 48 && c <= 57) ||
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    c === 95
  );
}

function isWhitespace(c: number): boolean {
  return c === 32 || c === 9 || c === 13 || c === 10;
}

function findFieldInRange(
  s: string,
  lineStart: number,
  lineEnd: number,
  keyWithEq: string
): number {
  const kLen = keyWithEq.length;
  const firstCode = keyWithEq.charCodeAt(0);
  const limit = lineEnd - kLen;
  for (let i = lineStart; i <= limit; i++) {
    if (s.charCodeAt(i) === firstCode && (i === lineStart || !isWordChar(s.charCodeAt(i - 1)))) {
      let match = true;
      for (let j = 1; j < kLen; j++) {
        if (s.charCodeAt(i + j) !== keyWithEq.charCodeAt(j)) {
          match = false;
          break;
        }
      }
      if (match) return i + kLen;
    }
  }
  return -1;
}

function parseUintAt(s: string, start: number, lineEnd: number): number {
  if (start < 0 || start >= lineEnd) return -1;
  let c = s.charCodeAt(start);
  if (c < 48 || c > 57) return -1;
  let val = c - 48;
  let i = start + 1;
  while (i < lineEnd) {
    c = s.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      val = val * 10 + (c - 48);
      i++;
    } else {
      if (isWordChar(c)) return -1;
      break;
    }
  }
  return val;
}

function matchLevelAt(s: string, pos: number, lineEnd: number): LogLevel | null {
  if (pos < 0 || pos >= lineEnd) return null;
  const c0 = s.charCodeAt(pos);
  let candidate: LogLevel | null = null;
  let len = 0;
  if (c0 === 69 && pos + 5 <= lineEnd) {
    if (
      s.charCodeAt(pos + 1) === 82 &&
      s.charCodeAt(pos + 2) === 82 &&
      s.charCodeAt(pos + 3) === 79 &&
      s.charCodeAt(pos + 4) === 82
    ) {
      candidate = "ERROR";
      len = 5;
    }
  } else if (c0 === 87 && pos + 4 <= lineEnd) {
    if (
      s.charCodeAt(pos + 1) === 65 &&
      s.charCodeAt(pos + 2) === 82 &&
      s.charCodeAt(pos + 3) === 78
    ) {
      candidate = "WARN";
      len = 4;
    }
  } else if (c0 === 73 && pos + 4 <= lineEnd) {
    if (
      s.charCodeAt(pos + 1) === 78 &&
      s.charCodeAt(pos + 2) === 70 &&
      s.charCodeAt(pos + 3) === 79
    ) {
      candidate = "INFO";
      len = 4;
    }
  } else if (c0 === 68 && pos + 5 <= lineEnd) {
    if (
      s.charCodeAt(pos + 1) === 69 &&
      s.charCodeAt(pos + 2) === 66 &&
      s.charCodeAt(pos + 3) === 85 &&
      s.charCodeAt(pos + 4) === 71
    ) {
      candidate = "DEBUG";
      len = 5;
    }
  }
  if (candidate === null) return null;
  const endPos = pos + len;
  if (endPos < lineEnd && isWordChar(s.charCodeAt(endPos))) {
    return null;
  }
  return candidate;
}

/**
 * Strictly O(N) zero-split, zero-regex scanner using monotonic indexOf cursor
 * and bounded charCode field parsing.
 */
export function scanLogLines(rawLog: string, filter: LogFilter): LogScanResult {
  const n = rawLog.length;
  const entries: MatchedLogEntry[] = [];
  let totalLines = 0;
  let errorCount = 0;
  let totalLatencyMs = 0;
  let maxLatencyMs = 0;

  let allowMask = 0;
  for (let i = 0; i < filter.levels.length; i++) {
    const lv = filter.levels[i];
    if (lv === "ERROR") allowMask |= 1;
    else if (lv === "WARN") allowMask |= 2;
    else if (lv === "INFO") allowMask |= 4;
    else if (lv === "DEBUG") allowMask |= 8;
  }

  const serviceToken = "service=" + filter.service;
  const serviceTokenLen = serviceToken.length;
  const minLatency = filter.minLatencyMs;

  // Monotonic indexOf cursor guarantees O(N) worst-case even when 0 lines match
  let nextSvcIdx = allowMask !== 0 ? rawLog.indexOf(serviceToken, 0) : -1;

  let pos = 0;
  while (pos < n) {
    let lineEnd = rawLog.indexOf("\n", pos);
    if (lineEnd === -1) lineEnd = n;
    const nextPos = lineEnd + 1;

    if (lineEnd > pos && rawLog.charCodeAt(lineEnd - 1) === 13) {
      lineEnd--;
    }

    let lineStart = pos;
    while (lineStart < lineEnd && isWhitespace(rawLog.charCodeAt(lineStart))) {
      lineStart++;
    }
    let trimmedEnd = lineEnd;
    while (trimmedEnd > lineStart && isWhitespace(rawLog.charCodeAt(trimmedEnd - 1))) {
      trimmedEnd--;
    }

    if (lineStart < trimmedEnd) {
      totalLines++;

      while (nextSvcIdx !== -1 && nextSvcIdx < lineStart) {
        nextSvcIdx = rawLog.indexOf(serviceToken, lineStart);
      }

      if (nextSvcIdx !== -1 && nextSvcIdx + serviceTokenLen <= trimmedEnd) {
        let candidateSvcIdx = nextSvcIdx;
        while (candidateSvcIdx !== -1 && candidateSvcIdx + serviceTokenLen <= trimmedEnd) {
          const svcEnd = candidateSvcIdx + serviceTokenLen;
          if (
            (candidateSvcIdx === lineStart || !isWordChar(rawLog.charCodeAt(candidateSvcIdx - 1))) &&
            (svcEnd === trimmedEnd || isWhitespace(rawLog.charCodeAt(svcEnd)))
          ) {
            // Confirm first service= on the line is this one
            const firstSvcVal = findFieldInRange(rawLog, lineStart, trimmedEnd, "service=");
            if (firstSvcVal === candidateSvcIdx + 8) {
              const levelValPos = findFieldInRange(rawLog, lineStart, trimmedEnd, "level=");
              const level = matchLevelAt(rawLog, levelValPos, trimmedEnd);
              if (level !== null) {
                const bit =
                  level === "ERROR" ? 1 : level === "WARN" ? 2 : level === "INFO" ? 4 : 8;
                if ((allowMask & bit) !== 0) {
                  const latValPos = findFieldInRange(rawLog, lineStart, trimmedEnd, "latencyMs=");
                  const latencyMs = parseUintAt(rawLog, latValPos, trimmedEnd);
                  if (latencyMs >= minLatency) {
                    const statusValPos = findFieldInRange(rawLog, lineStart, trimmedEnd, "status=");
                    const status = parseUintAt(rawLog, statusValPos, trimmedEnd);
                    if (status >= 0) {
                      const reqValPos = findFieldInRange(rawLog, lineStart, trimmedEnd, "reqId=");
                      if (
                        reqValPos !== -1 &&
                        reqValPos < trimmedEnd &&
                        !isWhitespace(rawLog.charCodeAt(reqValPos))
                      ) {
                        let reqEnd = reqValPos + 1;
                        while (reqEnd < trimmedEnd && !isWhitespace(rawLog.charCodeAt(reqEnd))) {
                          reqEnd++;
                        }
                        entries.push({
                          reqId: rawLog.slice(reqValPos, reqEnd),
                          level,
                          latencyMs,
                          status,
                        });
                        if (level === "ERROR") errorCount++;
                        totalLatencyMs += latencyMs;
                        if (latencyMs > maxLatencyMs) maxLatencyMs = latencyMs;
                      }
                    }
                  }
                }
              }
            }
            break;
          }
          // Rare case: token matched inside a longer word on same line, advance within line
          candidateSvcIdx = rawLog.indexOf(serviceToken, candidateSvcIdx + 1);
          nextSvcIdx = candidateSvcIdx;
        }
      }
    }

    pos = nextPos;
  }

  return {
    totalLines,
    matchedCount: entries.length,
    errorCount,
    totalLatencyMs,
    maxLatencyMs,
    entries,
  };
}
