import {
  CIRCULAR_MARKER, DEFAULT_SECRET_KEYS, REDACTED_EMAIL, REDACTED_MARKER,
  REDACTED_SSN, SECRET_KEY_SUFFIXES, type RedactOptions,
} from "./constants.ts";

export class KeyNormalizationHelper {
  public normalize(key: string): string {
    return key.toLowerCase().replace(/[^a-z0-9]/g, "");
  }
}

export class AuditRedactor {
  private readonly normalizer = new KeyNormalizationHelper();
  private readonly secretKeySet: ReadonlySet<string>;
  private readonly preserveEmails: boolean;

  public constructor(options?: RedactOptions) {
    const combined = new Set<string>(DEFAULT_SECRET_KEYS);
    if (options?.extraSensitiveKeys !== undefined) {
      for (const key of options.extraSensitiveKeys) {
        const normalized = this.normalizer.normalize(key);
        if (normalized.length > 0) combined.add(normalized);
      }
    }
    this.secretKeySet = combined;
    this.preserveEmails = options?.preserveEmails ?? false;
  }

  public isSensitiveKey(key: string): boolean {
    const normalized = this.normalizer.normalize(key);
    if (this.secretKeySet.has(normalized)) return true;
    for (const suffix of SECRET_KEY_SUFFIXES) {
      if (normalized.endsWith(suffix)) return true;
    }
    return false;
  }

  public scrubString(input: string): string {
    let output = input.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, `Bearer ${REDACTED_MARKER}`);
    output = output.replace(/\b\d{3}-\d{2}-\d{4}\b/g, REDACTED_SSN);
    if (!this.preserveEmails) {
      output = output.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, REDACTED_EMAIL);
    }
    return output;
  }

  public redact(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
    if (value === null || value === undefined || typeof value === "boolean") return value;
    if (typeof value === "string") return this.scrubString(value);
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value === "bigint") return value.toString();
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (typeof value !== "object") return String(value);
    if (seen.has(value)) return CIRCULAR_MARKER;
    seen.add(value);
    try {
      if (Array.isArray(value)) return value.map((item) => this.redact(item, seen));
      const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const output: Record<string, unknown> = {};
      for (const [k, rawVal] of entries) {
        const v: unknown = rawVal;
        if (v === undefined) continue;
        output[k] = this.isSensitiveKey(k) ? REDACTED_MARKER : this.redact(v, seen);
      }
      return output;
    } finally {
      seen.delete(value);
    }
  }
}
