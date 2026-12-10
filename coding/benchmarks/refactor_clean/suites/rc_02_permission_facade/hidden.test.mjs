import test from "node:test";
import assert from "node:assert/strict";
import { allowedActions, decidePermission } from "./src/index.ts";

const deny = reason => ({allowed: false, reason});
test("tenant mismatch outranks suspension and owner/admin bypass", () => {
  const actor = {user: "é", tenant: "north", roles: ["admin"], suspended: true};
  assert.deepEqual(decidePermission(actor, {tenant: "south", owner: "é"}, "archive"), deny("TENANT"));
  assert.deepEqual(decidePermission(actor, {tenant: "north"}, "constructor"), deny("SUSPENDED"));
});
test("unknown action outranks lock, but lock outranks missing capability", () => {
  const actor = {user: "u", tenant: "t", roles: ["Admin", "toString"]};
  const resource = {tenant: "t", locked: true};
  assert.deepEqual(decidePermission(actor, resource, "toString"), deny("UNKNOWN_ACTION"));
  assert.deepEqual(decidePermission(actor, resource, "edit"), deny("LOCKED"));
  assert.deepEqual(decidePermission(actor, resource, "read"), deny("CAPABILITY"));
  assert.deepEqual(allowedActions({...actor, roles: ["admin"]}, resource), ["read", "edit", "publish", "archive"]);
});
test("ownership is an exact identifier, not a case or Unicode normalization", () => {
  assert.deepEqual(allowedActions({user: "é", tenant: "t", roles: []}, {tenant: "t", owner: "e\u0301"}), []);
});
