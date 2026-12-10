import type { LogLevel, NodeEnv } from "./defaults.ts";

export interface ConfigValidationIssue {
  readonly key: string;
  readonly message: string;
}

export class ConfigIssueCollector {
  private readonly issues: ConfigValidationIssue[] = [];

  public add(key: string, message: string): void {
    this.issues.push({ key, message });
  }

  public hasIssues(): boolean {
    return this.issues.length > 0;
  }

  public list(): readonly ConfigValidationIssue[] {
    return [...this.issues];
  }
}

export class ConfigFieldValidator {
  public parseNodeEnv(raw: string | undefined, fallback: NodeEnv): NodeEnv | null {
    if (raw === undefined) return fallback;
    const lowered = raw.toLowerCase();
    if (lowered === "development" || lowered === "staging" || lowered === "production") {
      return lowered;
    }
    return null;
  }

  public parseLogLevel(raw: string | undefined, fallback: LogLevel): LogLevel | null {
    if (raw === undefined) return fallback;
    const lowered = raw.toLowerCase();
    if (lowered === "debug" || lowered === "info" || lowered === "warn" || lowered === "error") {
      return lowered;
    }
    return null;
  }

  public parseStrictInteger(raw: string | undefined, fallback: number, min: number, max: number): number | null {
    if (raw === undefined) return fallback;
    if (!/^[+-]?\d+$/.test(raw)) {
      return null;
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
      return null;
    }
    return parsed;
  }

  public parseStrictBoolean(raw: string | undefined, fallback: boolean): boolean | null {
    if (raw === undefined) return fallback;
    const lowered = raw.toLowerCase();
    if (lowered === "true" || lowered === "1" || lowered === "yes" || lowered === "on") {
      return true;
    }
    if (lowered === "false" || lowered === "0" || lowered === "no" || lowered === "off") {
      return false;
    }
    return null;
  }

  public validateDatabaseUrl(raw: string | undefined, nodeEnv: NodeEnv, fallback: string): { value: string | null; reason: string | null } {
    if (raw === undefined) {
      if (nodeEnv === "production") {
        return { value: null, reason: "must be set in production" };
      }
      return { value: fallback, reason: null };
    }
    if (!raw.startsWith("postgres://") && !raw.startsWith("postgresql://")) {
      return { value: null, reason: "must start with postgres:// or postgresql://" };
    }
    const afterScheme = raw.slice(raw.indexOf("://") + 3);
    if (afterScheme.length === 0 || /\s/.test(raw)) {
      return { value: null, reason: "must be a valid postgres connection URL without whitespace" };
    }
    return { value: raw, reason: null };
  }

  public parseAllowedOrigins(
    raw: string | undefined,
    nodeEnv: NodeEnv,
    fallback: readonly string[],
  ): { value: readonly string[] | null; reason: string | null } {
    if (raw === undefined) {
      return { value: [...fallback], reason: null };
    }
    const items: string[] = [];
    const seen = new Set<string>();
    for (const part of raw.split(",")) {
      const origin = part.trim();
      if (origin.length === 0) continue;
      if (origin !== "*" && !origin.startsWith("http://") && !origin.startsWith("https://")) {
        return { value: null, reason: `invalid origin "${origin}"` };
      }
      if (origin === "*" && nodeEnv === "production") {
        return { value: null, reason: "wildcard origin '*' is forbidden in production" };
      }
      if (!seen.has(origin)) {
        seen.add(origin);
        items.push(origin);
      }
    }
    if (items.length === 0) {
      return { value: [...fallback], reason: null };
    }
    return { value: items, reason: null };
  }
}
