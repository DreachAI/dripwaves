import test from "node:test";
import assert from "node:assert/strict";
import { reconcile } from "./src/index.ts";

const e = (id, revision, value) => ({tenant: "t", id, revision, value});
test("merges unilateral changes and returns sorted rows", () => {
  const base = [e("z", 1, "before"), e("a", 1, "before")];
  assert.deepEqual(reconcile("t", base, [e("z", 2, "local")], [e("a", 3, "remote")]), {
    entries: [e("a", 3, "remote"), e("z", 2, "local")], conflicts: [],
  });
});
test("ties choose remote and synthesize a new revision for divergent writes", () => {
  assert.deepEqual(reconcile("t", [e("a", 1, "old")], [e("a", 2, "L")], [e("a", 2, "R")]), {
    entries: [e("a", 3, "R")], conflicts: [{id: "a", winner: "remote", revision: 3}],
  });
});
