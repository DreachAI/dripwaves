import test from "node:test";
import assert from "node:assert/strict";
import { runDag, validateDag } from "./src/index.ts";

test("detects cycles, missing deps, duplicate IDs, and workspace mismatches deterministically", () => {
  assert.equal(validateDag([{ id: "a", workspaceId: "ws_1", dependsOn: ["a"] }]).code, "CYCLE_DETECTED");
  const cyc = validateDag([
    { id: "c", workspaceId: "ws_1", dependsOn: ["a"] },
    { id: "a", workspaceId: "ws_1", dependsOn: ["b"] },
    { id: "b", workspaceId: "ws_1", dependsOn: ["c"] },
  ]);
  assert.equal(cyc.ok, false);
  assert.equal(cyc.code, "CYCLE_DETECTED");
  assert.deepEqual(cyc.cycle, ["a", "b", "c", "a"]);

  assert.equal(validateDag([{ id: "a", workspaceId: "ws_1", dependsOn: ["ghost"] }]).code, "MISSING_DEPENDENCY");
  assert.equal(validateDag([{ id: "a", workspaceId: "ws_1" }, { id: "a", workspaceId: "ws_1" }]).code, "DUPLICATE_JOB_ID");
  assert.equal(validateDag([{ id: "a", workspaceId: "ws_2" }], "ws_1").code, "WORKSPACE_MISMATCH");
  assert.equal(validateDag([{ id: "  ", workspaceId: "ws_1" }]).code, "INVALID_JOB_ID");
});

test("handles duplicate dependency entries in dependsOn and multiple failed upstream blockers", async () => {
  const jobs = [
    { id: "f1", workspaceId: "ws_1" },
    { id: "f2", workspaceId: "ws_1" },
    { id: "join", workspaceId: "ws_1", dependsOn: ["f1", "f1", "f2"] },
  ];
  const res = await runDag(jobs, async (job) => {
    throw new Error(`fail:${job.id}`);
  });
  assert.equal(res.status, "failed");
  assert.equal(res.outcomes.join.status, "skipped");
  assert.deepEqual(res.outcomes.join.skippedBy, ["f1", "f2"]);
});

test("enforces maxConcurrency, failFast cancellation, retryIf predicate, and AbortSignal", async () => {
  let active = 0;
  let peak = 0;
  const jobs = [
    { id: "j1", workspaceId: "ws_1", priority: 3, maxAttempts: 3 },
    { id: "j2", workspaceId: "ws_1", priority: 2 },
    { id: "j3", workspaceId: "ws_1", priority: 1 },
  ];
  const resFailFast = await runDag(
    jobs,
    async (job) => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      if (job.id === "j1") throw new Error("fatal");
      return job.id;
    },
    { maxConcurrency: 1, failFast: true, retryIf: () => false },
  );
  assert.equal(peak, 1);
  assert.equal(resFailFast.outcomes.j1.attempts, 1);
  assert.equal(resFailFast.outcomes.j2.status, "cancelled");
  assert.equal(resFailFast.outcomes.j3.status, "cancelled");

  const controller = new AbortController();
  controller.abort();
  const aborted = await runDag([{ id: "only", workspaceId: "ws_1" }], async () => "never", { signal: controller.signal });
  assert.equal(aborted.status, "cancelled");
  assert.equal(aborted.outcomes.only.status, "cancelled");
  assert.deepEqual(aborted.executionOrder, []);
});

test("rejects workspace mismatch and invalid maxConcurrency in runDag", async () => {
  await assert.rejects(
    () => runDag([{ id: "a", workspaceId: "ws_other" }], async () => 1, { workspaceId: "ws_expected" }),
    /WORKSPACE_MISMATCH/,
  );
  await assert.rejects(
    () => runDag([{ id: "a", workspaceId: "ws_1" }], async () => 1, { maxConcurrency: 0 }),
    RangeError,
  );
});
