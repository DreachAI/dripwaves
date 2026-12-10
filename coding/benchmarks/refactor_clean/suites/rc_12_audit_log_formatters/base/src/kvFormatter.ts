import type { AuditEvent, AuditSeverity, FormatOptions } from "./constants.ts";
import { AuditRedactor } from "./redactor.ts";

function normalizeTs(ts: string | Date): string {
  const date = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(date.getTime())) throw new RangeError("Invalid audit event timestamp");
  return date.toISOString();
}

function flattenEntries(prefix: string, value: unknown, out: Array<[string, string]>): void {
  if (value === null || value === undefined) { out.push([prefix, "null"]); return; }
  if (typeof value !== "object") { out.push([prefix, String(value)]); return; }
  if (Array.isArray(value)) { out.push([prefix, JSON.stringify(value)]); return; }
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length === 0) { out.push([prefix, "{}"]); return; }
  for (const [k, rawVal] of entries) flattenEntries(prefix ? `${prefix}.${k}` : k, rawVal, out);
}

export class KeyValueAuditFormatter {
  private encodeKvValue(val: string): string {
    if (val.length === 0 || /[\s="\\\n\r]/.test(val)) {
      const escaped = val.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r");
      return `"${escaped}"`;
    }
    return val;
  }

  public format(event: AuditEvent, options?: FormatOptions): string {
    const redactor = new AuditRedactor(options);
    const pairs: Array<[string, string]> = [
      ["action", event.action.trim()],
      ["actorId", event.actorId.trim()],
      ["outcome", event.outcome],
      ["severity", event.severity],
      ["timestamp", normalizeTs(event.timestamp)],
      ["workspaceId", event.workspaceId.trim()],
    ];
    if (event.resourceId !== undefined && event.resourceId.trim().length > 0) {
      pairs.push(["resourceId", redactor.scrubString(event.resourceId.trim())]);
    }
    if (event.metadata !== undefined) {
      const redactedMeta = redactor.redact(event.metadata);
      if (typeof redactedMeta === "object" && redactedMeta !== null && !Array.isArray(redactedMeta)) {
        flattenEntries("meta", redactedMeta, pairs);
      }
    }
    pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return pairs.map(([k, v]) => `${k}=${this.encodeKvValue(v)}`).join(" ");
  }
}

export class CefAuditFormatter {
  private mapSeverity(severity: AuditSeverity): number {
    if (severity === "low") return 2;
    if (severity === "medium") return 5;
    if (severity === "high") return 8;
    return 10;
  }

  private escapeHeader(val: string): string {
    return val.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/[\r\n]/g, " ");
  }

  private escapeExtensionValue(val: string): string {
    return val.replace(/\\/g, "\\\\").replace(/=/g, "\\=").replace(/\n/g, "\\n").replace(/\r/g, "\\r");
  }

  public format(event: AuditEvent, options?: FormatOptions): string {
    const redactor = new AuditRedactor(options);
    const vendor = this.escapeHeader(options?.vendor ?? "DripAudit");
    const product = this.escapeHeader(options?.product ?? "Core");
    const action = this.escapeHeader(event.action.trim());
    const outcome = this.escapeHeader(event.outcome);
    const extPairs: Array<[string, string]> = [
      ["actorId", event.actorId.trim()],
      ["ts", normalizeTs(event.timestamp)],
      ["workspaceId", event.workspaceId.trim()],
    ];
    if (event.resourceId !== undefined && event.resourceId.trim().length > 0) {
      extPairs.push(["resourceId", redactor.scrubString(event.resourceId.trim())]);
    }
    if (event.metadata !== undefined) {
      const redactedMeta = redactor.redact(event.metadata);
      if (typeof redactedMeta === "object" && redactedMeta !== null && !Array.isArray(redactedMeta)) {
        flattenEntries("meta", redactedMeta, extPairs);
      }
    }
    extPairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const ext = extPairs.map(([k, v]) => `${k}=${this.escapeExtensionValue(v)}`).join(" ");
    return `CEF:0|${vendor}|${product}|1.0|${action}|${outcome}|${this.mapSeverity(event.severity)}|${ext}`;
  }
}
