import assert from "node:assert/strict";
import { ActivityFeed } from "./src/feed.ts";

const activity = (id, recordedAt) => ({ id, recordedAt, kind: "opened", actor: "Lee", summary: "plan" });

export default [
  ["timestamp-tie", () => {
    const feed = new ActivityFeed([activity("b", 20), activity("a", 20), activity("c", 10)]);
    const first = feed.read({ limit: 1 });
    const rest = feed.read({ limit: 2, cursor: first.nextCursor });
    assert.deepEqual([...first.items, ...rest.items].map((entry) => entry.id), ["a", "b", "c"]);
    assert.equal(rest.nextCursor, null);
  }],
  ["zero-limit", () => {
    const feed = new ActivityFeed([activity("a", 20)]);
    assert.deepEqual(feed.readCards({ limit: 0 }), { items: [], nextCursor: null });
  }],
];
