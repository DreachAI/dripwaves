import test from "node:test";
import assert from "node:assert/strict";
import { pageArticles, pageMembers, pageMessages } from "./src/index.ts";

test("applies stale boundaries without seeking an anchor row or crossing tenant slots", () => {
  const row = {tenant: "t", sequence: -2, redacted: false};
  const request = {tenant: "t", limit: 1};
  const first = pageMessages([{...row, id: "é:\n"}, {...row, id: "e\u0301"}, {...row, tenant: "foreign", id: "🦀"}], request);
  assert.equal(first.cursor, "m1:-2:é:\n");
  assert.equal(pageMessages([{...row, id: "z"}], {...request, cursor: first.cursor}).items[0].id, "z");
});
test("rejects noncanonical sort numbers, truncation, and foreign cursor families", () => {
  for (const cursor of ["a1:01:id", "a1:-0:id", "a1:2:", "a1:9007199254740992:id", "u1:1:id"]) {
    assert.throws(() => pageArticles([], {tenant: "t", limit: 1, cursor}), {message: "BAD_CURSOR"});
  }
  assert.throws(() => pageMembers([], {tenant: "t", limit: 51, cursor: ""}), {message: "BAD_LIMIT"});
});
