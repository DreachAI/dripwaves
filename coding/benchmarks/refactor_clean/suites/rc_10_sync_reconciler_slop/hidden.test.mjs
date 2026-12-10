import test from "node:test";
import assert from "node:assert/strict";
import { reconcile } from "./src/index.ts";

const e = (id, revision, value, tenant = "t") => Object.freeze({tenant, id, revision, value});
test("distinguishes omitted rows, empty strings and tombstones", () => {
  const base = [e("gone", 4, null), e("other", 1, "unchanged"), e("x", 1, "old")];
  const local = [e("x", 2, null)];
  const remote = [e("x", 8, ""), e("x", -1, "ignored", "other-tenant")];
  assert.deepEqual(reconcile("t", base, local, remote, "local"), {
    entries: [base[0], base[1], e("x", 9, null)],
    conflicts: [{id: "x", winner: "local", revision: 9}],
  });
  assert.deepEqual(reconcile("t", base, local, remote).entries.at(-1), e("x", 9, ""));
});
test("takes the highest source revision for convergent or unilateral content", () => {
  const id = "__proto__";
  const base = [e(id, 3, "old")];
  assert.deepEqual(reconcile("t", base, [e(id, 4, "changed")], [e(id, 9, "old")]), {
    entries: [e(id, 9, "changed")], conflicts: [],
  });
  assert.deepEqual(reconcile("t", base, [e(id, 4, null)], [e(id, 7, null)]).entries, [e(id, 7, null)]);
});
test("rejects stale revisions, duplicate rows and unsafe conflict increments", () => {
  const max = Number.MAX_SAFE_INTEGER;
  assert.throws(() => reconcile("t", [e("a", 2, "old")], [e("a", 2, null)], []), {message: "STALE:local:a"});
  assert.throws(() => reconcile("t", [], [], [e("a", 0, "x"), e("a", -1, "y")]), {message: "DUPLICATE:remote:a"});
  assert.throws(() => reconcile("t", [], [e("a", max, "x")], [e("a", 1, "y")]), {message: "OVERFLOW:a"});
});
