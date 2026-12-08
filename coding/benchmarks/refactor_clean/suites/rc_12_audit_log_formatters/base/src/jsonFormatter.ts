import type { AuditEvent, FormatOptions } from "./constants.ts";
import { AuditRedactor } from "./redactor.ts";

export class JsonAuditFormatter {
  public format(event: AuditEvent, options?: FormatOptions): string {
    const redactor = new AuditRedactor(options);
    const timestampIso = this.normalizeTimestamp(event.timestamp);
    const record: Record<string, unknown> = {
      action: event.action.trim(),
      actorId: event.actorId.trim(),
      outcome: event.outcome,
      severity: event.severity,
      timestamp: timestampIso,
      workspaceId: event.workspaceId.trim(),
    };
    if (event.resourceId !== undefined && event.resourceId.trim().length > 0) {
      record["resourceId"] = redactor.scrubString(event.resourceId.trim());
    }
    if (event.metadata !== undefined) {
      record["metadata"] = redactor.redact(event.metadata);
    }
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      sorted[key] = record[key];
    }
    return JSON.stringify(sorted);
  }

  private normalizeTimestamp(ts: string | Date): string {
    const date = ts instanceof Date ? ts : new Date(ts);
    if (Number.isNaN(date.getTime())) {
      throw new RangeError("Invalid audit event timestamp");
    }
    return date.toISOString();
  }
}
