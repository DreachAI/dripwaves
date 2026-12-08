import test from "node:test";
import assert from "node:assert/strict";
import { formatAuditEvent, redactValue, REDACTED_MARKER } from "./src/index.ts";

const baseEvent = {
  workspaceId: "ws_123",
  actorId: "usr_456",
  action: "user.login",
  outcome: "success",
  severity: "low",
  timestamp: "2026-05-01T12:00:00.000Z",
  metadata: {
    ip: "10.0.0.1",
    api_key: "sk-live-secret",
    nested: { clientSecret: "xyz", note: "ok" },
  },
};

test("formats JSON with sorted keys and redacted secrets", () => {
  const out = formatAuditEvent(baseEvent, "json");
  const parsed = JSON.parse(out);
  assert.deepEqual(Object.keys(parsed), ["action", "actorId", "metadata", "outcome", "severity", "timestamp", "workspaceId"]);
  assert.equal(parsed.metadata.api_key, REDACTED_MARKER);
  assert.equal(parsed.metadata.nested.clientSecret, REDACTED_MARKER);
  assert.equal(parsed.metadata.ip, "10.0.0.1");
});

test("formats KV with flattened metadata and proper quoting", () => {
  const out = formatAuditEvent(
    { ...baseEvent, metadata: { message: "hello world", password: "pw" } },
    "kv",
  );
  assert.equal(
    out,
    'action=user.login actorId=usr_456 meta.message="hello world" meta.password=[REDACTED] outcome=success severity=low timestamp=2026-05-01T12:00:00.000Z workspaceId=ws_123',
  );
});

test("formats CEF with mapped severity and escaped delimiters", () => {
  const out = formatAuditEvent(
    { ...baseEvent, action: "policy|update", severity: "critical", metadata: { expr: "a=b" } },
    "cef",
  );
  assert.equal(
    out,
    "CEF:0|DripAudit|Core|1.0|policy\\|update|success|10|actorId=usr_456 meta.expr=a\\=b ts=2026-05-01T12:00:00.000Z workspaceId=ws_123",
  );
});

test("redactValue scrubs bearer tokens, SSNs, and emails by default", () => {
  const out = redactValue({
    header: "Bearer eyJhbGciOiJIUzI1NiJ9.abc.def",
    bio: "Contact alice@example.com or SSN 123-45-6789",
  });
  assert.deepEqual(out, {
    bio: "Contact [REDACTED_EMAIL] or SSN [REDACTED_SSN]",
    header: "Bearer [REDACTED]",
  });
});
