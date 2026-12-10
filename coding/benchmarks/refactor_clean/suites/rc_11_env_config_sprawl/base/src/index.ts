import { ConfigDefaultsProvider, type LogLevel, type NodeEnv, type ServiceConfig } from "./defaults.ts";
import { EnvConfigReader } from "./reader.ts";
import { ConfigFieldValidator, ConfigIssueCollector, type ConfigValidationIssue } from "./validator.ts";

export type { LogLevel, NodeEnv, ServiceConfig, ConfigValidationIssue };

export interface ParseConfigOptions {
  readonly prefix?: string;
}

export type ConfigParseResult =
  | { readonly ok: true; readonly config: ServiceConfig }
  | { readonly ok: false; readonly errors: readonly ConfigValidationIssue[] };

export const DEFAULT_SERVICE_CONFIG: ServiceConfig = new ConfigDefaultsProvider().buildSnapshot();

class ServiceConfigParser {
  private readonly defaults = new ConfigDefaultsProvider();
  private readonly validator = new ConfigFieldValidator();

  public parse(
    env: Readonly<Record<string, string | undefined>>,
    options?: ParseConfigOptions,
  ): ConfigParseResult {
    const prefix = options?.prefix ?? "";
    const reader = new EnvConfigReader(env, prefix);
    const raw = reader.readAll();
    const collector = new ConfigIssueCollector();

    const parsedNodeEnv = this.validator.parseNodeEnv(raw.nodeEnv, this.defaults.getDefaultNodeEnv());
    if (parsedNodeEnv === null) {
      collector.add(reader.formatKey("NODE_ENV"), "must be one of development, staging, production");
    }
    const effectiveNodeEnv: NodeEnv = parsedNodeEnv ?? this.defaults.getDefaultNodeEnv();

    const host = raw.host ?? this.defaults.getDefaultHost();
    if (/\s/.test(host)) {
      collector.add(reader.formatKey("HOST"), "must not contain whitespace");
    }

    const port = this.validator.parseStrictInteger(raw.port, this.defaults.getDefaultPort(), 1, 65535);
    if (port === null) {
      collector.add(reader.formatKey("PORT"), "must be an integer between 1 and 65535");
    }

    const requestTimeoutMs = this.validator.parseStrictInteger(
      raw.requestTimeoutMs,
      this.defaults.getDefaultRequestTimeoutMs(),
      100,
      120000,
    );
    if (requestTimeoutMs === null) {
      collector.add(reader.formatKey("REQUEST_TIMEOUT_MS"), "must be an integer between 100 and 120000");
    }

    const maxConnections = this.validator.parseStrictInteger(
      raw.maxConnections,
      this.defaults.getDefaultMaxConnections(),
      1,
      500,
    );
    if (maxConnections === null) {
      collector.add(reader.formatKey("MAX_CONNECTIONS"), "must be an integer between 1 and 500");
    }

    const enableMetrics = this.validator.parseStrictBoolean(
      raw.enableMetrics,
      this.defaults.getDefaultEnableMetrics(),
    );
    if (enableMetrics === null) {
      collector.add(reader.formatKey("ENABLE_METRICS"), "must be a boolean (true/false/1/0/yes/no/on/off)");
    }

    const dbCheck = this.validator.validateDatabaseUrl(
      raw.databaseUrl,
      effectiveNodeEnv,
      this.defaults.getDefaultDatabaseUrl(),
    );
    if (dbCheck.value === null) {
      collector.add(reader.formatKey("DATABASE_URL"), dbCheck.reason ?? "invalid database URL");
    }

    const originsCheck = this.validator.parseAllowedOrigins(
      raw.allowedOrigins,
      effectiveNodeEnv,
      this.defaults.getDefaultAllowedOrigins(),
    );
    if (originsCheck.value === null) {
      collector.add(reader.formatKey("ALLOWED_ORIGINS"), originsCheck.reason ?? "invalid origins");
    }

    const logLevel = this.validator.parseLogLevel(raw.logLevel, this.defaults.getDefaultLogLevel());
    if (logLevel === null) {
      collector.add(reader.formatKey("LOG_LEVEL"), "must be one of debug, info, warn, error");
    }

    if (collector.hasIssues()) {
      return { ok: false, errors: collector.list() };
    }

    return {
      ok: true,
      config: {
        nodeEnv: effectiveNodeEnv,
        host,
        port: port ?? this.defaults.getDefaultPort(),
        requestTimeoutMs: requestTimeoutMs ?? this.defaults.getDefaultRequestTimeoutMs(),
        maxConnections: maxConnections ?? this.defaults.getDefaultMaxConnections(),
        enableMetrics: enableMetrics ?? this.defaults.getDefaultEnableMetrics(),
        databaseUrl: dbCheck.value ?? this.defaults.getDefaultDatabaseUrl(),
        allowedOrigins: originsCheck.value ?? [...this.defaults.getDefaultAllowedOrigins()],
        logLevel: logLevel ?? this.defaults.getDefaultLogLevel(),
      },
    };
  }
}

export function parseServiceConfig(
  env: Readonly<Record<string, string | undefined>>,
  options?: ParseConfigOptions,
): ConfigParseResult {
  return new ServiceConfigParser().parse(env, options);
}
