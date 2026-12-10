import assert from "node:assert/strict";
import { CatalogSearch } from "./src/search.ts";

const doc = (docId, text, category = "tools") => ({ docId, title: "", text, category, available: true });
const ids = (index, text, options = {}) => index.top({ text, limit: 8, ...options }).map((hit) => hit.docId);
const fixture = (...documents) => {
  const index = new CatalogSearch();
  for (const document of documents) index.put(document);
  return index;
};

export default [
  ["reingest-tombstone", () => {
    const index = fixture(doc("a", "rope"));
    index.remove("a");
    index.put(doc("a", "chain"));
    assert.deepEqual(ids(index, "chain"), ["a"]);
    assert.deepEqual(ids(index, "rope"), []);
  }],
  ["delete-document-frequency", () => {
    const index = fixture(doc("old", "blue old"), doc("live", "blue new"));
    index.remove("old");
    const [hit] = index.top({ text: "blue", limit: 1 });
    assert.ok(Math.abs(hit.score - Math.log1p(1 / 3)) < 1e-12);
  }],
  ["or-facet", () => {
    const index = fixture(doc("tool", "bench"), doc("other", "seat", "furniture"));
    assert.deepEqual(ids(index, "bench seat", { mode: "any", category: "tools" }), ["tool"]);
  }],
  ["empty-query-score", () => assert.deepEqual(fixture(doc("a", "drill")).top({ text: " \t ", limit: 2 }), [])],
  ["deterministic-tie", () => {
    const index = fixture(doc("b", "saw"), doc("a", "saw"), doc("c", "saw"));
    assert.deepEqual(ids(index, "saw", { limit: 2 }), ["a", "b"]);
  }],
];
