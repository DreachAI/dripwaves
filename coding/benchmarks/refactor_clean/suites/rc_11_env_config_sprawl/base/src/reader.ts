export interface RawEnvRecord {
  readonly nodeEnv: string | undefined;
  readonly host: string | undefined;
  readonly port: string | undefined;
  readonly requestTimeoutMs: string | undefined;
  readonly maxConnections: string | undefined;
  readonly enableMetrics: string | undefined;
  readonly databaseUrl: string | undefined;
  readonly allowedOrigins: string | undefined;
  readonly logLevel: string | undefined;
}

export class EnvConfigReader {
  private readonly source: Readonly<Record<string, string | undefined>>;
  private readonly prefix: string;

  public constructor(source: Readonly<Record<string, string | undefined>>, prefix: string) {
    this.source = source;
    this.prefix = prefix;
  }

  public formatKey(baseKey: string): string {
    return `${this.prefix}${baseKey}`;
  }

  private readRaw(baseKey: string): string | undefined {
    const key = this.formatKey(baseKey);
    if (!Object.hasOwn(this.source, key)) {
      return undefined;
    }
    const raw = this.source[key];
    if (raw === undefined) {
      return undefined;
    }
    const trimmed = raw.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  }

  public readAll(): RawEnvRecord {
    return {
      nodeEnv: this.readRaw("NODE_ENV"),
      host: this.readRaw("HOST"),
      port: this.readRaw("PORT"),
      requestTimeoutMs: this.readRaw("REQUEST_TIMEOUT_MS"),
      maxConnections: this.readRaw("MAX_CONNECTIONS"),
      enableMetrics: this.readRaw("ENABLE_METRICS"),
      databaseUrl: this.readRaw("DATABASE_URL"),
      allowedOrigins: this.readRaw("ALLOWED_ORIGINS"),
      logLevel: this.readRaw("LOG_LEVEL"),
    };
  }
}
