import test from "node:test";
import assert from "node:assert/strict";
import { advanceWorkflow } from "./src/index.ts";

const audit = Object.freeze([]);
const review = Object.freeze({tenant: "t", owner: "r", status: "review", version: 5, audit});
const actor = {tenant: "t", id: "r", roles: ["reviewer", "admin"]};
const reject = {action: "reject", expectedVersion: 5, note: "\u2003"};
test("guards compose tenant, CAS, legal action, actor, then note", () => {
  const decide = (who, request) => advanceWorkflow(review, who, request).code;
  assert.equal(decide({...actor, tenant: "x"}, {...reject, expectedVersion: 1}), "TENANT");
  assert.equal(decide(actor, {...reject, expectedVersion: 1, action: "__proto__"}), "VERSION");
  assert.equal(decide(actor, {...reject, action: "__proto__"}), "TRANSITION");
  assert.equal(decide(actor, reject), "ACTOR");
  assert.equal(decide({...actor, id: "peer"}, reject), "NOTE");
});
test("length uses UTF-16, successful rejection returns a new draft", () => {
  const peer = {...actor, id: "peer"};
  const note = "🦀".repeat(64);
  const result = advanceWorkflow(review, peer, {...reject, note: ` ${note} `});
  assert.equal(result.workflow.audit[0].note, note);
  assert.equal(result.workflow.status, "draft");
  assert.equal(result.workflow.version, 6);
  assert.equal(advanceWorkflow(review, peer, {...reject, note: `${note}a`}).code, "NOTE");
  assert.deepEqual(review.audit, []);
});
