import test from "node:test";
import assert from "node:assert/strict";
import { formatAuditEvent, redactValue, REDACTED_MARKER } from "./src/index.ts";

test("redacts separator variants, custom suffixes, and extraSensitiveKeys without mutating input", () => {
  const input = {
    "X-Custom-Token": "abc",
    "Set-Cookie": "sid=123",
    stripe_secret: "whsec_123",
    taxId: "99-999999",
    safe: "hello",
  };
  const snapshot = structuredClone(input);
  const redacted = redactValue(input, { extraSensitiveKeys: ["tax-id"] });
  assert.deepEqual(input, snapshot);
  assert.deepEqual(redacted, {
    "Set-Cookie": REDACTED_MARKER,
    "X-Custom-Token": REDACTED_MARKER,
    safe: "hello",
    stripe_secret: REDACTED_MARKER,
    taxId: REDACTED_MARKER,
  });
});

test("handles circular references, non-finite numbers, undefined fields, and Dates", () => {
  const node = { a: 1, badNum: Number.NaN, inf: Number.POSITIVE_INFINITY, skip: undefined, when: new Date("2026-01-02T03:04:05Z") };
  node.self = node;
  const out = redactValue(node);
  assert.deepEqual(out, {
    a: 1,
    badNum: null,
    inf: null,
    self: "[Circular]",
    when: "2026-01-02T03:04:05.000Z",
  });
  assert.equal("skip" in out, false);
});

test("handles shared non-circular DAG object references without falsely marking [Circular]", () => {
  const shared = { label: "ok", apiKey: "secret" };
  const out = redactValue({ first: shared, second: shared });
  assert.deepEqual(out, {
    first: { apiKey: REDACTED_MARKER, label: "ok" },
    second: { apiKey: REDACTED_MARKER, label: "ok" },
  });
});

test("preserveEmails option keeps emails while still scrubbing SSNs and bearer tokens", () => {
  const out = formatAuditEvent(
    {
      workspaceId: "ws_1",
      actorId: "act_1",
      action: "invite.send",
      outcome: "success",
      severity: "medium",
      timestamp: new Date("2026-06-01T00:00:00Z"),
      resourceId: "mailto:bob@corp.io",
      metadata: { note: "bob@corp.io ssn 111-22-3333 Bearer tok_999" },
    },
    "json",
    { preserveEmails: true },
  );
  const parsed = JSON.parse(out);
  assert.equal(parsed.resourceId, "mailto:bob@corp.io");
  assert.equal(parsed.metadata.note, "bob@corp.io ssn [REDACTED_SSN] Bearer [REDACTED]");
});

test("escapes newlines, quotes, backslashes, and empty strings in KV and CEF", () => {
  const event = {
    workspaceId: "ws_1",
    actorId: "act_1",
    action: "doc\\edit\nnow",
    outcome: "failure",
    severity: "high",
    timestamp: "2026-07-01T00:00:00Z",
    metadata: { empty: "", line: 'a="1"\nb\\c', emptyObj: {}, list: [1, "a@b.com"] },
  };
  const kv = formatAuditEvent(event, "kv");
  assert.ok(kv.includes('meta.empty=""'));
  assert.ok(kv.includes('meta.emptyObj={}'));
  assert.ok(kv.includes('meta.line="a=\\"1\\"\\nb\\\\c"'));
  assert.ok(kv.includes('meta.list="[1,\\"[REDACTED_EMAIL]\\"]"'));

  const cef = formatAuditEvent(event, "cef", { vendor: "V|1", product: "P\\2" });
  assert.ok(cef.startsWith("CEF:0|V\\|1|P\\\\2|1.0|doc\\\\edit now|failure|8|"));
  assert.ok(cef.includes("meta.line=a\\=\"1\"\\nb\\\\c"));
});

test("rejects blank workspaceId, actorId, action, or invalid timestamp", () => {
  const good = {
    workspaceId: "ws_1",
    actorId: "act_1",
    action: "ping",
    outcome: "success",
    severity: "low",
    timestamp: "2026-01-01T00:00:00Z",
  };
  assert.throws(() => formatAuditEvent({ ...good, workspaceId: "   " }, "json"), RangeError);
  assert.throws(() => formatAuditEvent({ ...good, actorId: "" }, "kv"), RangeError);
  assert.throws(() => formatAuditEvent({ ...good, action: "\t" }, "cef"), RangeError);
  assert.throws(() => formatAuditEvent({ ...good, timestamp: "not-a-date" }, "json"), RangeError);
});
