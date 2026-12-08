import test from "node:test";
import assert from "node:assert/strict";
import { runDag, topologicalLayers, validateDag } from "./src/index.ts";

test("computes deterministic topological layers with priority and lexical tie-breaking", () => {
  const jobs = [
    { id: "b", workspaceId: "ws_1", priority: 1 },
    { id: "a", workspaceId: "ws_1", priority: 1 },
    { id: "high", workspaceId: "ws_1", priority: 5 },
    { id: "join", workspaceId: "ws_1", dependsOn: ["a", "b", "high"] },
  ];
  assert.deepEqual(topologicalLayers(jobs), [["high", "a", "b"], ["join"]]);
});

test("runs DAG respecting dependencies, concurrency, and retries", async () => {
  let flakyCount = 0;
  const delays = [];
  const jobs = [
    { id: "fetch", workspaceId: "ws_1", priority: 10 },
    { id: "enrich", workspaceId: "ws_1", dependsOn: ["fetch"], maxAttempts: 3, baseDelayMs: 10 },
    { id: "save", workspaceId: "ws_1", dependsOn: ["enrich"] },
  ];
  const res = await runDag(
    jobs,
    async (job) => {
      if (job.id === "enrich" && ++flakyCount < 3) throw new Error("transient");
      return `done:${job.id}`;
    },
    { maxConcurrency: 2, sleep: async (ms) => { delays.push(ms); } },
  );
  assert.equal(res.status, "succeeded");
  assert.deepEqual(res.executionOrder, ["fetch", "enrich", "save"]);
  assert.equal(res.outcomes.enrich.attempts, 3);
  assert.deepEqual(delays, [10, 20]);
});

test("propagates failure to downstream dependents while running independent branches", async () => {
  const jobs = [
    { id: "bad", workspaceId: "ws_1", priority: 2 },
    { id: "child", workspaceId: "ws_1", dependsOn: ["bad"] },
    { id: "grandchild", workspaceId: "ws_1", dependsOn: ["child"] },
    { id: "good", workspaceId: "ws_1", priority: 1 },
  ];
  const res = await runDag(jobs, async (job) => {
    if (job.id === "bad") throw new Error("boom");
    return job.id;
  });
  assert.equal(res.status, "failed");
  assert.equal(res.outcomes.bad.status, "failed");
  assert.equal(res.outcomes.good.status, "succeeded");
  assert.deepEqual(res.outcomes.child.skippedBy, ["bad"]);
  assert.deepEqual(res.outcomes.grandchild.skippedBy, ["bad"]);
});
