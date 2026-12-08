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

/**
 * Filter structured space-delimited log lines:
 *   <ts> level=<LEVEL> service=<SVC> reqId=<ID> latencyMs=<INT> status=<INT> msg="..."
 * Ignores blank/whitespace-only lines.
 */
export function scanLogLines(rawLog: string, filter: LogFilter): LogScanResult {
  const lines = rawLog.split(/\r?\n/);
  const allowedLevels = filter.levels;
  const entries: MatchedLogEntry[] = [];
  let totalLines = 0;
  let errorCount = 0;
  let totalLatencyMs = 0;
  let maxLatencyMs = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.length === 0) continue;
    totalLines++;

    const kvRe = new RegExp("(\\w+)=(\"[^\"]*\"|[^\\s]+)", "g");
    const fields: Record<string, string> = {};
    let m: RegExpExecArray | null;
    while ((m = kvRe.exec(line)) !== null) {
      if (!(m[1] in fields)) {
        fields[m[1]] = m[2];
      }
    }

    const rawLevel = fields["level"];
    const service = fields["service"];
    const reqId = fields["reqId"];
    const rawLatency = fields["latencyMs"];
    const rawStatus = fields["status"];

    if (
      !rawLevel ||
      !/^(ERROR|WARN|INFO|DEBUG)$/.test(rawLevel) ||
      !service ||
      !reqId ||
      !rawLatency ||
      !/^\d+$/.test(rawLatency) ||
      !rawStatus ||
      !/^\d+$/.test(rawStatus)
    ) {
      continue;
    }

    const level = rawLevel as LogLevel;
    const latencyMs = Number.parseInt(rawLatency, 10);
    const status = Number.parseInt(rawStatus, 10);

    if (
      allowedLevels.includes(level) &&
      service === filter.service &&
      latencyMs >= filter.minLatencyMs
    ) {
      entries.push({
        reqId,
        level,
        latencyMs,
        status,
      });
      if (level === "ERROR") errorCount++;
      totalLatencyMs += latencyMs;
      if (latencyMs > maxLatencyMs) maxLatencyMs = latencyMs;
    }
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
