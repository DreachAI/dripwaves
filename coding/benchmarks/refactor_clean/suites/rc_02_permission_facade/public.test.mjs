import test from "node:test";
import assert from "node:assert/strict";
import { allowedActions, decidePermission } from "./src/index.ts";

test("combines capabilities in display order", () => {
  const actor = {user: "hana", tenant: "drip", roles: ["publisher", "editor", "editor"]};
  assert.deepEqual(allowedActions(actor, {tenant: "drip"}), ["read", "edit", "publish"]);
});
test("ownership can edit a resource without explicit roles", () => {
  const actor = {user: "hana", tenant: "drip", roles: []};
  assert.deepEqual(decidePermission(actor, {tenant: "drip", owner: "hana"}, "edit"), {allowed: true});
});
