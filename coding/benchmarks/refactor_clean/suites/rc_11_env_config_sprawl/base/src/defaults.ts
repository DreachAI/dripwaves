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

export class ConfigDefaultsProvider {
  public getDefaultNodeEnv(): NodeEnv {
    return "development";
  }

  public getDefaultHost(): string {
    return "127.0.0.1";
  }

  public getDefaultPort(): number {
    return 8080;
  }

  public getDefaultRequestTimeoutMs(): number {
    return 15000;
  }

  public getDefaultMaxConnections(): number {
    return 20;
  }

  public getDefaultEnableMetrics(): boolean {
    return true;
  }

  public getDefaultDatabaseUrl(): string {
    return "postgres://localhost:5432/app";
  }

  public getDefaultAllowedOrigins(): readonly string[] {
    return ["http://localhost:3000"];
  }

  public getDefaultLogLevel(): LogLevel {
    return "info";
  }

  public buildSnapshot(): ServiceConfig {
    return {
      nodeEnv: this.getDefaultNodeEnv(),
      host: this.getDefaultHost(),
      port: this.getDefaultPort(),
      requestTimeoutMs: this.getDefaultRequestTimeoutMs(),
      maxConnections: this.getDefaultMaxConnections(),
      enableMetrics: this.getDefaultEnableMetrics(),
      databaseUrl: this.getDefaultDatabaseUrl(),
      allowedOrigins: [...this.getDefaultAllowedOrigins()],
      logLevel: this.getDefaultLogLevel(),
    };
  }
}
