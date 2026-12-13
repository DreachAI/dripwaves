import assert from "node:assert/strict";
import test from "node:test";
import { actionSchema, type Action } from "../browser/contract.ts";

test("each browser action accepts only its own fields", () => {
  const actions: Action[] = [
    { op: "move", x: 0, y: 0 }, { op: "click", x: 1279, y: 799 },
    { op: "doubleClick", x: 10, y: 20 }, { op: "drag", x: 0, y: 0, toX: 1279, toY: 799 },
    { op: "wheel", x: 100, y: 200, dx: 0, dy: -400 },
    { op: "type", text: "a".repeat(4096) }, { op: "key", key: "Shift+Tab" },
    { op: "tab", index: 0 }, { op: "new", target: "app" }, { op: "new", target: "search" },
    { op: "close" }, { op: "wait", ms: 5000 }, { op: "done" },
  ];
  for (const action of actions) {
    assert.deepEqual(actionSchema.parse(action), action);
    assert.equal(actionSchema.safeParse({ ...action, url: "https://example.test/" }).success, false);
  }
});

test("rejects invalid pixels, unsafe shortcuts, arbitrary destinations and excess input", () => {
  for (const action of [
    { op: "move", x: -1, y: 0 }, { op: "click", x: 1280, y: 0 },
    { op: "doubleClick", x: 0, y: 800 }, { op: "wheel", x: 0.1, y: 0, dx: 0, dy: 1 },
    { op: "drag", x: 0, y: 0, toX: 1280, toY: 0 }, { op: "drag", x: 0, y: 0, toX: 0, toY: -1 },
    { op: "key", key: "Control+v" }, { op: "key", key: "Control+l" }, { op: "key", key: "F12" },
    { op: "goto", url: "https://example.test/" }, { op: "new", target: "file:///" },
    { op: "tab", index: -1 }, { op: "type", text: "" }, { op: "type", text: "a".repeat(4097) },
    { op: "wait", ms: 0 }, { op: "wait", ms: "100" }, { op: "wait", ms: 5001 },
  ]) assert.equal(actionSchema.safeParse(action).success, false, action.op);
});
