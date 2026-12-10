import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SERVICE_CONFIG, parseServiceConfig } from "./src/index.ts";

test("returns defaults when env is empty", () => {
  const result = parseServiceConfig({});
  assert.equal(result.ok, true);
  assert.deepEqual(result.config, DEFAULT_SERVICE_CONFIG);
});

test("parses valid staging configuration with prefix", () => {
  const result = parseServiceConfig(
    {
      APP_NODE_ENV: " Staging ",
      APP_HOST: "0.0.0.0",
      APP_PORT: " 9000 ",
      APP_REQUEST_TIMEOUT_MS: "30000",
      APP_MAX_CONNECTIONS: "100",
      APP_ENABLE_METRICS: "no",
      APP_DATABASE_URL: "postgresql://user:pass@db.internal:5432/prod",
      APP_ALLOWED_ORIGINS: "https://a.example.com, http://b.example.com",
      APP_LOG_LEVEL: "WARN",
    },
    { prefix: "APP_" },
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.config, {
    nodeEnv: "staging",
    host: "0.0.0.0",
    port: 9000,
    requestTimeoutMs: 30000,
    maxConnections: 100,
    enableMetrics: false,
    databaseUrl: "postgresql://user:pass@db.internal:5432/prod",
    allowedOrigins: ["https://a.example.com", "http://b.example.com"],
    logLevel: "warn",
  });
});

test("collects multiple validation issues with prefixed keys", () => {
  const result = parseServiceConfig(
    {
      SVC_PORT: "70000",
      SVC_ENABLE_METRICS: "maybe",
      SVC_LOG_LEVEL: "trace",
    },
    { prefix: "SVC_" },
  );
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.errors.map((e) => e.key),
    ["SVC_PORT", "SVC_ENABLE_METRICS", "SVC_LOG_LEVEL"],
  );
});

test("enforces production database URL and forbids wildcard origins in production", () => {
  const res = parseServiceConfig({
    NODE_ENV: "production",
    ALLOWED_ORIGINS: "https://app.example.com, *",
  });
  assert.equal(res.ok, false);
  assert.deepEqual(
    res.errors.map((e) => e.key),
    ["DATABASE_URL", "ALLOWED_ORIGINS"],
  );
});
