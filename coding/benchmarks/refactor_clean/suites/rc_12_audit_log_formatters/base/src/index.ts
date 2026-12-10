import {
  REDACTED_MARKER,
  type AuditEvent,
  type AuditFormat,
  type AuditSeverity,
  type FormatOptions,
  type RedactOptions,
} from "./constants.ts";
import { JsonAuditFormatter } from "./jsonFormatter.ts";
import { CefAuditFormatter, KeyValueAuditFormatter } from "./kvFormatter.ts";
import { AuditRedactor } from "./redactor.ts";

export { REDACTED_MARKER };
export type { AuditEvent, AuditFormat, AuditSeverity, FormatOptions, RedactOptions };

class AuditEventValidator {
  public validate(event: AuditEvent): void {
    if (event.workspaceId.trim().length === 0) {
      throw new RangeError("workspaceId must be a non-empty string");
    }
    if (event.actorId.trim().length === 0) {
      throw new RangeError("actorId must be a non-empty string");
    }
    if (event.action.trim().length === 0) {
      throw new RangeError("action must be a non-empty string");
    }
  }
}

class AuditFormatterRegistry {
  private readonly validator = new AuditEventValidator();
  private readonly jsonFormatter = new JsonAuditFormatter();
  private readonly kvFormatter = new KeyValueAuditFormatter();
  private readonly cefFormatter = new CefAuditFormatter();

  public dispatch(event: AuditEvent, format: AuditFormat, options?: FormatOptions): string {
    this.validator.validate(event);
    if (format === "json") {
      return this.jsonFormatter.format(event, options);
    }
    if (format === "kv") {
      return this.kvFormatter.format(event, options);
    }
    return this.cefFormatter.format(event, options);
  }
}

const DEFAULT_REGISTRY = new AuditFormatterRegistry();

export function redactValue(value: unknown, options?: RedactOptions): unknown {
  return new AuditRedactor(options).redact(value);
}

export function formatAuditEvent(
  event: AuditEvent,
  format: AuditFormat,
  options?: FormatOptions,
): string {
  return DEFAULT_REGISTRY.dispatch(event, format, options);
}
