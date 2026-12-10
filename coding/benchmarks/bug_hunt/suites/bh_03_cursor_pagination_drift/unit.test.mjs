import assert from "node:assert/strict";
import { ActivityFeed } from "./src/feed.ts";

const activity = (id, recordedAt, kind = "opened") =>
  ({ id, recordedAt, kind, actor: "Mira", summary: "renewal" });
const fixture = () => new ActivityFeed([
  activity("old", 10), activity("new", 40, "closed"), activity("mid", 20, "commented"),
]);
const ids = (page) => page.items.map((entry) => entry.id);

export default [
  ["feed sorts newest first regardless of append order", () => assert.deepEqual(ids(fixture().read({ limit: 5 })),
    ["new", "mid", "old"])],
  ["next page begins after the previous page", () => {
    const feed = fixture();
    const first = feed.read({ limit: 2 });
    const second = feed.read({ limit: 2, cursor: first.nextCursor });
    assert.deepEqual([ids(first), ids(second), second.nextCursor], [["new", "mid"], ["old"], null]);
  }],
  ["filters on activity kind", () => assert.deepEqual(ids(fixture().read({ kind: "closed", limit: 2 })), ["new"])],
  ["cards share pagination and project a title", () => {
    const feed = fixture();
    assert.equal(feed.readCards({ limit: 1 }).items[0].title, "Mira closed renewal");
    assert.equal(feed.readCards({ limit: 1 }).nextCursor, feed.read({ limit: 1 }).nextCursor);
  }],
  ["rejects an invalid page token", () => assert.throws(() => fixture().read({ cursor: "unknown", limit: 1 }))],
  ["rejects a fractional limit", () => assert.throws(() => fixture().read({ limit: 1.5 }))],
  ["rejects duplicate ids on append", () => assert.throws(() => fixture().append(activity("mid", 60)))],
  ["reads from an empty feed", () => assert.deepEqual(new ActivityFeed().read({ limit: 2 }),
    { items: [], nextCursor: null })],
];
