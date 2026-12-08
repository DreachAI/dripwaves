import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SERVICE_CONFIG, parseServiceConfig } from "./src/index.ts";

test("rejects non-strict integer formats including floats, hex, trailing chars, and scientific notation", () => {
  for (const badPort of ["8080.0", "0x1f90", "8080abc", "1e3", "0", "-1", "65536", "9007199254740993"]) {
    const res = parseServiceConfig({ PORT: badPort });
    assert.equal(res.ok, false, `expected failure for port=${badPort}`);
    assert.equal(res.errors[0].key, "PORT");
  }
});

test("accepts boundary integer values and all boolean aliases", () => {
  const truthy = ["true", "TRUE", "1", "yes", "Yes", "on", " ON "];
  const falsy = ["false", "FALSE", "0", "no", "No", "off", " OFF "];
  for (const raw of truthy) {
    const res = parseServiceConfig({ PORT: "1", REQUEST_TIMEOUT_MS: "100", MAX_CONNECTIONS: "1", ENABLE_METRICS: raw });
    assert.equal(res.ok, true);
    assert.equal(res.config.enableMetrics, true);
  }
  for (const raw of falsy) {
    const res = parseServiceConfig({ PORT: "65535", REQUEST_TIMEOUT_MS: "120000", MAX_CONNECTIONS: "500", ENABLE_METRICS: raw });
    assert.equal(res.ok, true);
    assert.equal(res.config.enableMetrics, false);
  }
});

test("treats whitespace-only env values as absent and deduplicates origins preserving order", () => {
  const res = parseServiceConfig({
    HOST: "   ",
    PORT: "\t\n",
    ALLOWED_ORIGINS: " , https://b.test , https://a.test , https://b.test , ",
  });
  assert.equal(res.ok, true);
  assert.equal(res.config.host, "127.0.0.1");
  assert.equal(res.config.port, 8080);
  assert.deepEqual(res.config.allowedOrigins, ["https://b.test", "https://a.test"]);
});

test("comma-only ALLOWED_ORIGINS falls back to default and does not alias DEFAULT_SERVICE_CONFIG", () => {
  const res = parseServiceConfig({ ALLOWED_ORIGINS: " , , " });
  assert.equal(res.ok, true);
  assert.deepEqual(res.config.allowedOrigins, DEFAULT_SERVICE_CONFIG.allowedOrigins);
  assert.notEqual(res.config.allowedOrigins, DEFAULT_SERVICE_CONFIG.allowedOrigins);
});

test("ignores prototype-inherited keys on env object", () => {
  const proto = { PORT: "9999", NODE_ENV: "production" };
  const env = Object.create(proto);
  env.PORT = "4000";
  const res = parseServiceConfig(env);
  assert.equal(res.ok, true);
  assert.equal(res.config.nodeEnv, "development");
  assert.equal(res.config.port, 4000);
});

test("rejects malformed database URLs and host containing internal whitespace", () => {
  const res = parseServiceConfig({
    HOST: "bad host",
    DATABASE_URL: "postgres://",
  });
  assert.equal(res.ok, false);
  assert.deepEqual(res.errors.map((e) => e.key), ["HOST", "DATABASE_URL"]);

  const resSpace = parseServiceConfig({
    DATABASE_URL: "postgres://localhost:5432/my db",
  });
  assert.equal(resSpace.ok, false);
  assert.deepEqual(resSpace.errors.map((e) => e.key), ["DATABASE_URL"]);
});

test("allows wildcard origin in development and staging", () => {
  for (const envName of ["development", "staging"]) {
    const res = parseServiceConfig({ NODE_ENV: envName, ALLOWED_ORIGINS: "*" });
    assert.equal(res.ok, true);
    assert.deepEqual(res.config.allowedOrigins, ["*"]);
  }
});

test("reports all errors in deterministic canonical field order", () => {
  const res = parseServiceConfig({
    LOG_LEVEL: "nope",
    ALLOWED_ORIGINS: "ftp://bad",
    DATABASE_URL: "mysql://localhost/db",
    ENABLE_METRICS: "2",
    MAX_CONNECTIONS: "501",
    REQUEST_TIMEOUT_MS: "99",
    PORT: "0",
    HOST: "a b",
    NODE_ENV: "qa",
  });
  assert.equal(res.ok, false);
  assert.deepEqual(
    res.errors.map((e) => e.key),
    [
      "NODE_ENV",
      "HOST",
      "PORT",
      "REQUEST_TIMEOUT_MS",
      "MAX_CONNECTIONS",
      "ENABLE_METRICS",
      "DATABASE_URL",
      "ALLOWED_ORIGINS",
      "LOG_LEVEL",
    ],
  );
});
