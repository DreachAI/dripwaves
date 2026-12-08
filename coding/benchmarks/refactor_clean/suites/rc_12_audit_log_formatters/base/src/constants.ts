export const REDACTED_MARKER = "[REDACTED]";
export const REDACTED_EMAIL = "[REDACTED_EMAIL]";
export const REDACTED_SSN = "[REDACTED_SSN]";
export const CIRCULAR_MARKER = "[Circular]";

export const DEFAULT_SECRET_KEYS: readonly string[] = [
  "password", "passwd", "secret", "apikey", "accesstoken", "refreshtoken",
  "authtoken", "token", "authorization", "cookie", "setcookie", "privatekey",
  "clientsecret", "ssn", "creditcard", "cardnumber", "cvv", "bearer",
];

export const SECRET_KEY_SUFFIXES: readonly string[] = [
  "password", "secret", "token", "apikey", "privatekey",
];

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
