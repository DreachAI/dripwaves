import test from "node:test";
import assert from "node:assert/strict";
import { finishAttempt, planDeliveries } from "./src/index.ts";

test("filters before deduplication and honors first eligible endpoint in input order", () => {
  const sub = {tenant: "α", id: "__proto__", enabled: true, endpoint: "/first", topics: ["*"]};
  const jobs = planDeliveries({tenant: "α", id: "e", topic: "É", createdAt: 0}, [
    {...sub, tenant: "β"}, {...sub, topics: ["é"]}, sub, {...sub, id: "2"}, {...sub, endpoint: "/duplicate"},
  ]);
  assert.deepEqual(jobs.map(j => [j.subscription, j.endpoint]), [["__proto__", "/first"], ["2", "/first"]]);
});
test("clamps retry hints and anchors against clock rollback; final attempt never retries", () => {
  const job = Object.freeze({event: "e", subscription: "α", endpoint: "/a", attempt: 4, dueAt: 500});
  assert.equal(finishAttempt(job, 429, 0, 1e9).delivery.dueAt, 30500);
  assert.equal(finishAttempt(job, 0, 0, -1).delivery.dueAt, 8500);
  assert.deepEqual(finishAttempt({...job, attempt: 5}, 408, 0), {state: "failed"});
  assert.deepEqual(finishAttempt(job, 500.5, 0), {state: "failed"});
  assert.throws(() => finishAttempt(job, 204, NaN), {message: "BAD_TIME"});
});
