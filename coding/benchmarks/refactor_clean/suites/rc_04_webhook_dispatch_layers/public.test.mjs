import test from "node:test";
import assert from "node:assert/strict";
import { finishAttempt, planDeliveries } from "./src/index.ts";

const event = {tenant: "t", id: "e", topic: "invoice", createdAt: 100};
test("plans only matching enabled subscriptions", () => {
  const one = {tenant: "t", id: "a", endpoint: "/a", enabled: true, topics: ["invoice"]};
  assert.deepEqual(planDeliveries(event, [one, {...one, id: "b", enabled: false}, {...one, id: "c", topics: []}]),
    [{event: "e", subscription: "a", endpoint: "/a", attempt: 1, dueAt: 100}]);
});
test("classifies success, terminal client errors and a transient retry", () => {
  const job = {event: "e", subscription: "a", endpoint: "/a", attempt: 1, dueAt: 100};
  assert.deepEqual(finishAttempt(job, 204, 200), {state: "delivered"});
  assert.deepEqual(finishAttempt(job, 404, 200), {state: "failed"});
  assert.deepEqual(finishAttempt(job, 503, 200), {state: "retry", delivery: {...job, attempt: 2, dueAt: 2200}});
});
