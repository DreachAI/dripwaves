import test from "node:test";
import assert from "node:assert/strict";
import { advanceWorkflow } from "./src/index.ts";

const draft = {tenant: "t", owner: "owner", status: "draft", version: 0, audit: []};
test("submit then approve with sequential audit versions", () => {
  const author = {tenant: "t", id: "owner", roles: []};
  const reviewer = {tenant: "t", id: "r", roles: ["reviewer"]};
  const {workflow: review} = advanceWorkflow(draft, author, {action: "submit", expectedVersion: 0});
  const {workflow: approved} = advanceWorkflow(review, reviewer, {action: "approve", expectedVersion: 1, note: " good "});
  assert.equal(approved.status, "approved");
  assert.deepEqual(approved.audit, [
    {by: "owner", from: "draft", to: "review", action: "submit", version: 1},
    {by: "r", from: "review", to: "approved", action: "approve", version: 2, note: "good"},
  ]);
  assert.deepEqual(draft.audit, []);
});
test("reject requires a nonblank reason", () => {
  const reviewer = {tenant: "t", id: "r", roles: ["reviewer"]};
  assert.deepEqual(advanceWorkflow({...draft, status: "review"}, reviewer, {action: "reject", expectedVersion: 0, note: " "}),
    {ok: false, code: "NOTE"});
});
