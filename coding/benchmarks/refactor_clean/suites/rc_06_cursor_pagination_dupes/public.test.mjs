import test from "node:test";
import assert from "node:assert/strict";
import { pageArticles, pageMembers, pageMessages } from "./src/index.ts";

test("uses an exclusive article cursor and leaves its input order untouched", () => {
  const rows = Object.freeze(["b", "a"].map(id => ({tenant: "t", id, published: true, publishedAt: 4})));
  const first = pageArticles(rows, {tenant: "t", limit: 1});
  assert.deepEqual(first, {items: [rows[1]], cursor: "a1:4:a"});
  assert.deepEqual(pageArticles(rows, {tenant: "t", limit: 1, cursor: first.cursor}),
    {items: [rows[0]], cursor: null});
});
test("excludes redacted messages and sorts members oldest-first", () => {
  assert.deepEqual(pageMessages([{tenant: "t", id: "m", sequence: 1, redacted: true}], {tenant: "t", limit: 4}),
    {items: [], cursor: null});
  const items = [3, 1].map(joinedAt => ({tenant: "t", joinedAt, id: String(joinedAt), active: true}));
  assert.equal(pageMembers(items, {tenant: "t", limit: 1}).cursor, "u1:1:1");
});
