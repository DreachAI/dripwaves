import test from "node:test";
import assert from "node:assert/strict";
import { compileFilter } from "./src/index.ts";

const row = (status, tags, title = "", tenant = "t") => ({status, tags, title, tenant});
test("AND binds tighter than OR; NOT binds tighter than AND", () => {
  const match = compileFilter("t", 'status="open" OR tag="urgent" AND NOT title~"draft"');
  assert.equal(match(row("open", [], "draft")), true);
  assert.equal(match(row("closed", ["urgent"], "draft")), false);
  assert.equal(match(row("closed", ["urgent"], "release")), true);
  assert.equal(match(row("open", ["urgent"], "release", "other")), false);
});
test("parentheses alter precedence", () => {
  const match = compileFilter("t", '(status="open" OR status="pending") AND tag="urgent"');
  assert.equal(match(row("open", [])), false);
  assert.equal(match(row("pending", ["urgent"])), true);
});
