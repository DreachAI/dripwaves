import assert from "node:assert/strict";
import { CatalogSearch } from "./src/search.ts";

const doc = (docId, text, opts = {}) => ({ docId, title: "", text, category: "tools", available: true, ...opts });
const query = (text, opts = {}) => ({ text, limit: 20, ...opts });
const ids = (hits) => hits.map((hit) => hit.docId);
function fixture(...docs) {
  const index = new CatalogSearch();
  for (const item of docs) index.put(item);
  return index;
}

export default [
  ["matches normalized terms across title and text", () => {
    const index = fixture(doc("a", "DRILL bit", { title: "Cordless" }));
    assert.deepEqual(ids(index.top(query("cordless drill"))), ["a"]);
  }],
  ["all mode requires every term", () => {
    const index = fixture(doc("a", "steel saw"), doc("b", "steel hammer"));
    assert.deepEqual(ids(index.top(query("steel saw"))), ["a"]);
  }],
  ["any mode combines distinct matching rows", () => {
    const index = fixture(doc("a", "saw"), doc("b", "hammer"));
    assert.deepEqual(new Set(ids(index.top(query("saw hammer", { mode: "any" })))), new Set(["a", "b"]));
  }],
  ["category filters all-term results", () => {
    const index = fixture(doc("a", "gloves"), doc("b", "gloves", { category: "apparel" }));
    assert.deepEqual(ids(index.top(query("gloves", { category: "apparel" }))), ["b"]);
  }],
  ["availability can narrow catalog results", () => {
    const index = fixture(doc("a", "drill", { available: false }), doc("b", "drill"));
    assert.deepEqual(ids(index.top(query("drill", { availableOnly: true }))), ["b"]);
  }],
  ["higher term frequency improves equally long matches", () => {
    const index = fixture(doc("a", "tap red"), doc("b", "tap tap"));
    assert.deepEqual(ids(index.top(query("tap"))), ["b", "a"]);
  }],
  ["top K returns the highest score", () => {
    const index = fixture(doc("a", "tap red"), doc("b", "tap tap"));
    assert.deepEqual(ids(index.top(query("tap", { limit: 1 }))), ["b"]);
  }],
  ["a zero limit returns no hits", () => assert.deepEqual(fixture(doc("a", "tap")).top(query("tap", { limit: 0 })), [])],
  ["deletion immediately removes that result", () => {
    const index = fixture(doc("a", "drill"), doc("b", "hammer"));
    assert.equal(index.remove("a"), true);
    assert.deepEqual(index.top(query("drill")), []);
  }],
  ["removing an unknown item is a no-op", () => assert.equal(fixture().remove("missing"), false)],
  ["updating live content retires old terms", () => {
    const index = fixture(doc("a", "tap"));
    index.put(doc("a", "wrench"));
    assert.deepEqual([ids(index.top(query("tap"))), ids(index.top(query("wrench")))], [[], ["a"]]);
  }],
  ["repeated query tokens do not boost score", () => {
    const index = fixture(doc("a", "tap"));
    assert.equal(index.top(query("tap tap"))[0].score, index.top(query("tap"))[0].score);
  }],
];
