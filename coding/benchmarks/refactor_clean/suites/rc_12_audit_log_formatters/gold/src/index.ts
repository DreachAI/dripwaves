export const REDACTED_MARKER = "[REDACTED]";

export type AuditSeverity = "low" | "medium" | "high" | "critical";
export type AuditFormat = "json" | "kv" | "cef";

export interface AuditEvent {
  readonly workspaceId: string;
  readonly actorId: string;
  readonly action: string;
  readonly outcome: "success" | "failure";
  readonly severity: AuditSeverity;
  readonly timestamp: string | Date;
  readonly resourceId?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface RedactOptions {
  readonly extraSensitiveKeys?: readonly string[];
  readonly preserveEmails?: boolean;
}

export interface FormatOptions extends RedactOptions {
  readonly vendor?: string;
  readonly product?: string;
}

const SECRET_KEYS = new Set([
  "password", "passwd", "secret", "apikey", "accesstoken", "refreshtoken",
  "authtoken", "token", "authorization", "cookie", "setcookie", "privatekey",
  "clientsecret", "ssn", "creditcard", "cardnumber", "cvv", "bearer",
]);
const SECRET_SUFFIXES = ["password", "secret", "token", "apikey", "privatekey"] as const;
const SEVERITY_CODE: Readonly<Record<AuditSeverity, number>> = { low: 2, medium: 5, high: 8, critical: 10 };

const normKey = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]/g, "");
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const buildSecretSet = (extra?: readonly string[]): ReadonlySet<string> => {
  if (!extra?.length) return SECRET_KEYS;
  const set = new Set(SECRET_KEYS);
  for (const key of extra) {
    const n = normKey(key);
    if (n) set.add(n);
  }
  return set;
};

const isSensitive = (key: string, secrets: ReadonlySet<string>): boolean => {
  const n = normKey(key);
  return secrets.has(n) || SECRET_SUFFIXES.some((s) => n.endsWith(s));
};

const scrub = (text: string, preserveEmails: boolean): string => {
  let out = text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, `Bearer ${REDACTED_MARKER}`)
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[REDACTED_SSN]");
  if (!preserveEmails) out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]");
  return out;
};

function walkRedact(value: unknown, secrets: ReadonlySet<string>, preserveEmails: boolean, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined || typeof value === "boolean") return value;
  if (typeof value === "string") return scrub(value, preserveEmails);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => walkRedact(item, secrets, preserveEmails, seen));
    const out: Record<string, unknown> = {};
    for (const [k, raw] of Object.entries(value).sort(([a], [b]) => cmp(a, b))) {
      const v: unknown = raw;
      if (v === undefined) continue;
      out[k] = isSensitive(k, secrets) ? REDACTED_MARKER : walkRedact(v, secrets, preserveEmails, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function redactValue(value: unknown, options?: RedactOptions): unknown {
  return walkRedact(value, buildSecretSet(options?.extraSensitiveKeys), options?.preserveEmails ?? false, new WeakSet());
}

const flatten = (prefix: string, value: unknown, out: Array<[string, string]>): void => {
  if (value === null || value === undefined) { out.push([prefix, "null"]); return; }
  if (typeof value !== "object") { out.push([prefix, String(value)]); return; }
  if (Array.isArray(value)) { out.push([prefix, JSON.stringify(value)]); return; }
  const entries = Object.entries(value).sort(([a], [b]) => cmp(a, b));
  if (entries.length === 0) { out.push([prefix, "{}"]); return; }
  for (const [k, v] of entries) flatten(prefix ? `${prefix}.${k}` : k, v, out);
};

const quoteKv = (v: string): string =>
  !v || /[\s="\\\n\r]/.test(v)
    ? `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r")}"`
    : v;

const escCefHdr = (v: string): string => v.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/[\r\n]/g, " ");
const escCefExt = (v: string): string => v.replace(/\\/g, "\\\\").replace(/=/g, "\\=").replace(/\n/g, "\\n").replace(/\r/g, "\\r");

export function formatAuditEvent(event: AuditEvent, format: AuditFormat, options?: FormatOptions): string {
  const workspaceId = event.workspaceId.trim();
  const actorId = event.actorId.trim();
  const action = event.action.trim();
  if (!workspaceId) throw new RangeError("workspaceId must be a non-empty string");
  if (!actorId) throw new RangeError("actorId must be a non-empty string");
  if (!action) throw new RangeError("action must be a non-empty string");
  const date = event.timestamp instanceof Date ? event.timestamp : new Date(event.timestamp);
  if (Number.isNaN(date.getTime())) throw new RangeError("Invalid audit event timestamp");

  const preserveEmails = options?.preserveEmails ?? false;
  const secrets = buildSecretSet(options?.extraSensitiveKeys);
  const resourceId = event.resourceId?.trim();
  const scrubbedResource = resourceId ? scrub(resourceId, preserveEmails) : undefined;
  const meta = event.metadata !== undefined ? walkRedact(event.metadata, secrets, preserveEmails, new WeakSet()) : undefined;
  const ts = date.toISOString();

  if (format === "json") {
    const rec: Record<string, unknown> = { action, actorId, outcome: event.outcome, severity: event.severity, timestamp: ts, workspaceId };
    if (meta !== undefined) rec["metadata"] = meta;
    if (scrubbedResource !== undefined) rec["resourceId"] = scrubbedResource;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(rec).sort(cmp)) sorted[k] = rec[k];
    return JSON.stringify(sorted);
  }

  const pairs: Array<[string, string]> = format === "kv"
    ? [["action", action], ["actorId", actorId], ["outcome", event.outcome], ["severity", event.severity], ["timestamp", ts], ["workspaceId", workspaceId]]
    : [["actorId", actorId], ["ts", ts], ["workspaceId", workspaceId]];
  if (scrubbedResource !== undefined) pairs.push(["resourceId", scrubbedResource]);
  if (typeof meta === "object" && meta !== null && !Array.isArray(meta)) flatten("meta", meta, pairs);
  pairs.sort(([a], [b]) => cmp(a, b));

  if (format === "kv") return pairs.map(([k, v]) => `${k}=${quoteKv(v)}`).join(" ");
  const ext = pairs.map(([k, v]) => `${k}=${escCefExt(v)}`).join(" ");
  return `CEF:0|${escCefHdr(options?.vendor ?? "DripAudit")}|${escCefHdr(options?.product ?? "Core")}|1.0|${escCefHdr(action)}|${escCefHdr(event.outcome)}|${SEVERITY_CODE[event.severity]}|${ext}`;
}
