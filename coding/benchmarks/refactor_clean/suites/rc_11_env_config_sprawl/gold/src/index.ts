export type NodeEnv = "development" | "staging" | "production";
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface ServiceConfig {
  readonly nodeEnv: NodeEnv;
  readonly host: string;
  readonly port: number;
  readonly requestTimeoutMs: number;
  readonly maxConnections: number;
  readonly enableMetrics: boolean;
  readonly databaseUrl: string;
  readonly allowedOrigins: readonly string[];
  readonly logLevel: LogLevel;
}

export interface ConfigValidationIssue {
  readonly key: string;
  readonly message: string;
}

export interface ParseConfigOptions {
  readonly prefix?: string;
}

export type ConfigParseResult =
  | { readonly ok: true; readonly config: ServiceConfig }
  | { readonly ok: false; readonly errors: readonly ConfigValidationIssue[] };

export const DEFAULT_SERVICE_CONFIG: ServiceConfig = {
  nodeEnv: "development",
  host: "127.0.0.1",
  port: 8080,
  requestTimeoutMs: 15000,
  maxConnections: 20,
  enableMetrics: true,
  databaseUrl: "postgres://localhost:5432/app",
  allowedOrigins: ["http://localhost:3000"],
  logLevel: "info",
};

const NODE_ENVS: Readonly<Record<string, NodeEnv>> = {
  development: "development",
  staging: "staging",
  production: "production",
};

const LOG_LEVELS: Readonly<Record<string, LogLevel>> = {
  debug: "debug",
  info: "info",
  warn: "warn",
  error: "error",
};

const BOOLS: Readonly<Record<string, boolean>> = {
  true: true,
  "1": true,
  yes: true,
  on: true,
  false: false,
  "0": false,
  no: false,
  off: false,
};

const readTrimmed = (env: Readonly<Record<string, string | undefined>>, key: string): string | undefined => {
  if (!Object.hasOwn(env, key)) return undefined;
  const trimmed = env[key]?.trim();
  return trimmed ? trimmed : undefined;
};

const parseIntRange = (raw: string | undefined, fallback: number, min: number, max: number): number | null => {
  if (raw === undefined) return fallback;
  if (!/^[+-]?\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
};

const parseOrigins = (
  raw: string | undefined,
  nodeEnv: NodeEnv,
): { readonly value: readonly string[] | null; readonly reason: string | null } => {
  if (raw === undefined) return { value: [...DEFAULT_SERVICE_CONFIG.allowedOrigins], reason: null };
  const items: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const origin = part.trim();
    if (!origin) continue;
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
  return { value: items.length > 0 ? items : [...DEFAULT_SERVICE_CONFIG.allowedOrigins], reason: null };
};

export function parseServiceConfig(
  env: Readonly<Record<string, string | undefined>>,
  options?: ParseConfigOptions,
): ConfigParseResult {
  const prefix = options?.prefix ?? "";
  const errors: ConfigValidationIssue[] = [];
  const key = (name: string): string => `${prefix}${name}`;
  const get = (name: string): string | undefined => readTrimmed(env, key(name));
  const fail = (name: string, message: string): void => {
    errors.push({ key: key(name), message });
  };

  const rawEnv = get("NODE_ENV");
  const nodeEnv = rawEnv === undefined ? DEFAULT_SERVICE_CONFIG.nodeEnv : NODE_ENVS[rawEnv.toLowerCase()] ?? null;
  if (nodeEnv === null) fail("NODE_ENV", "must be one of development, staging, production");
  const effectiveEnv: NodeEnv = nodeEnv ?? DEFAULT_SERVICE_CONFIG.nodeEnv;

  const host = get("HOST") ?? DEFAULT_SERVICE_CONFIG.host;
  if (/\s/.test(host)) fail("HOST", "must not contain whitespace");

  const port = parseIntRange(get("PORT"), DEFAULT_SERVICE_CONFIG.port, 1, 65535);
  if (port === null) fail("PORT", "must be an integer between 1 and 65535");

  const requestTimeoutMs = parseIntRange(get("REQUEST_TIMEOUT_MS"), DEFAULT_SERVICE_CONFIG.requestTimeoutMs, 100, 120000);
  if (requestTimeoutMs === null) fail("REQUEST_TIMEOUT_MS", "must be an integer between 100 and 120000");

  const maxConnections = parseIntRange(get("MAX_CONNECTIONS"), DEFAULT_SERVICE_CONFIG.maxConnections, 1, 500);
  if (maxConnections === null) fail("MAX_CONNECTIONS", "must be an integer between 1 and 500");

  const rawMetrics = get("ENABLE_METRICS");
  const enableMetrics = rawMetrics === undefined ? DEFAULT_SERVICE_CONFIG.enableMetrics : BOOLS[rawMetrics.toLowerCase()] ?? null;
  if (enableMetrics === null) fail("ENABLE_METRICS", "must be a boolean (true/false/1/0/yes/no/on/off)");

  const rawDb = get("DATABASE_URL");
  let databaseUrl: string | null = DEFAULT_SERVICE_CONFIG.databaseUrl;
  if (rawDb === undefined) {
    if (effectiveEnv === "production") {
      databaseUrl = null;
      fail("DATABASE_URL", "must be set in production");
    }
  } else if (!rawDb.startsWith("postgres://") && !rawDb.startsWith("postgresql://")) {
    databaseUrl = null;
    fail("DATABASE_URL", "must start with postgres:// or postgresql://");
  } else if (rawDb.slice(rawDb.indexOf("://") + 3).length === 0 || /\s/.test(rawDb)) {
    databaseUrl = null;
    fail("DATABASE_URL", "must be a valid postgres connection URL without whitespace");
  } else {
    databaseUrl = rawDb;
  }

  const origins = parseOrigins(get("ALLOWED_ORIGINS"), effectiveEnv);
  if (origins.value === null) fail("ALLOWED_ORIGINS", origins.reason ?? "invalid origins");

  const rawLog = get("LOG_LEVEL");
  const logLevel = rawLog === undefined ? DEFAULT_SERVICE_CONFIG.logLevel : LOG_LEVELS[rawLog.toLowerCase()] ?? null;
  if (logLevel === null) fail("LOG_LEVEL", "must be one of debug, info, warn, error");

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    config: {
      nodeEnv: effectiveEnv,
      host,
      port: port ?? DEFAULT_SERVICE_CONFIG.port,
      requestTimeoutMs: requestTimeoutMs ?? DEFAULT_SERVICE_CONFIG.requestTimeoutMs,
      maxConnections: maxConnections ?? DEFAULT_SERVICE_CONFIG.maxConnections,
      enableMetrics: enableMetrics ?? DEFAULT_SERVICE_CONFIG.enableMetrics,
      databaseUrl: databaseUrl ?? DEFAULT_SERVICE_CONFIG.databaseUrl,
      allowedOrigins: origins.value ?? [...DEFAULT_SERVICE_CONFIG.allowedOrigins],
      logLevel: logLevel ?? DEFAULT_SERVICE_CONFIG.logLevel,
    },
  };
}
