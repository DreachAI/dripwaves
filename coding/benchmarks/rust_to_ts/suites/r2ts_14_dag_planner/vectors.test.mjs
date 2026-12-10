import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { planDag } = await import(target);

function mustPlan(tasks) {
  const res = planDag(tasks);
  if (!res.ok) assert.fail(`expected ok plan, got error ${JSON.stringify(res.error)}`);
  return res.value;
}

test("handles empty task list cleanly", () => {
  const plan = mustPlan([]);
  assert.deepEqual(plan.topoOrder, []);
  assert.deepEqual(plan.layers, []);
  assert.equal(plan.totalDuration, 0n);
  assert.deepEqual(plan.criticalPath, []);
  assert.equal(plan.schedules.size, 0);
});

test("computes diamond DAG layers, slack, makespan, and critical path", () => {
  const plan = mustPlan([
    { id: "start", duration: 2n, deps: [] },
    { id: "fast", duration: 3n, deps: ["start"] },
    { id: "slow", duration: 8n, deps: ["start"] },
    { id: "end", duration: 4n, deps: ["fast", "slow"] },
  ]);
  assert.deepEqual(plan.topoOrder, ["start", "fast", "slow", "end"]);
  assert.deepEqual(plan.layers, [["start"], ["fast", "slow"], ["end"]]);
  assert.equal(plan.totalDuration, 14n);
  assert.deepEqual(plan.criticalPath, ["start", "slow", "end"]);
  assert.deepEqual(plan.schedules.get("fast"), {
    earliestStart: 2n,
    earliestFinish: 5n,
    latestStart: 7n,
    latestFinish: 10n,
    slack: 5n,
    isCritical: false,
  });
  assert.deepEqual(plan.schedules.get("slow"), {
    earliestStart: 2n,
    earliestFinish: 10n,
    latestStart: 2n,
    latestFinish: 10n,
    slack: 0n,
    isCritical: true,
  });
});

test("Kahn topological sort breaks ties lexicographically at every step", () => {
  const plan = mustPlan([
    { id: "c", duration: 1n, deps: [] },
    { id: "a", duration: 1n, deps: [] },
    { id: "b", duration: 1n, deps: ["a"] },
    { id: "aa", duration: 1n, deps: ["a"] },
  ]);
  // Ready initially: [a, c] -> pop a -> unlocks aa, b -> ready: [aa, b, c] -> pop aa, b, c
  assert.deepEqual(plan.topoOrder, ["a", "aa", "b", "c"]);
});

test("detects self-loop cycle with exact canonical path", () => {
  const res = planDag([{ id: "self", duration: 1n, deps: ["self"] }]);
  assert.deepEqual(res, {
    ok: false,
    error: { kind: "CycleDetected", cycle: ["self", "self"] },
  });
});

test("detects 3-node cycle and rotates to start at lexicographically smallest node", () => {
  // Execution edges: c -> b -> a -> c (b depends on c, a depends on b, c depends on a)
  const res = planDag([
    { id: "b", duration: 1n, deps: ["c"] },
    { id: "a", duration: 1n, deps: ["b"] },
    { id: "c", duration: 1n, deps: ["a"] },
  ]);
  assert.deepEqual(res, {
    ok: false,
    error: { kind: "CycleDetected", cycle: ["a", "c", "b", "a"] },
  });
});

test("detects cycle disconnected from an acyclic prefix component", () => {
  const res = planDag([
    { id: "init", duration: 1n, deps: [] },
    { id: "x", duration: 1n, deps: ["init", "y"] },
    { id: "y", duration: 1n, deps: ["x"] },
  ]);
  assert.deepEqual(res, {
    ok: false,
    error: { kind: "CycleDetected", cycle: ["x", "y", "x"] },
  });
});

test("rejects duplicate task IDs, empty task IDs, and missing dependencies", () => {
  assert.deepEqual(planDag([{ id: "", duration: 1n, deps: [] }]), {
    ok: false,
    error: { kind: "EmptyTaskId" },
  });
  assert.deepEqual(
    planDag([
      { id: "a", duration: 1n, deps: [] },
      { id: "a", duration: 2n, deps: [] },
    ]),
    { ok: false, error: { kind: "DuplicateTask", id: "a" } },
  );
  assert.deepEqual(planDag([{ id: "a", duration: 1n, deps: ["ghost"] }]), {
    ok: false,
    error: { kind: "MissingDependency", taskId: "a", depId: "ghost" },
  });
});

test("rejects negative duration and u64 cumulative duration overflow", () => {
  assert.deepEqual(planDag([{ id: "neg", duration: -1n, deps: [] }]), {
    ok: false,
    error: { kind: "NegativeDuration", id: "neg" },
  });
  const max = 18446744073709551615n;
  assert.deepEqual(
    planDag([
      { id: "a", duration: max, deps: [] },
      { id: "b", duration: 1n, deps: ["a"] },
    ]),
    { ok: false, error: { kind: "DurationOverflow" } },
  );
});

test("handles duplicate dependency entries in deps array without inflating in-degree", () => {
  const plan = mustPlan([
    { id: "a", duration: 3n, deps: [] },
    { id: "b", duration: 4n, deps: ["a", "a", "a"] },
  ]);
  assert.deepEqual(plan.topoOrder, ["a", "b"]);
  assert.equal(plan.totalDuration, 7n);
});

test("handles tied critical paths deterministically by choosing lexicographically smallest path", () => {
  const plan = mustPlan([
    { id: "s", duration: 1n, deps: [] },
    { id: "p2", duration: 5n, deps: ["s"] },
    { id: "p1", duration: 5n, deps: ["s"] },
    { id: "t", duration: 2n, deps: ["p1", "p2"] },
  ]);
  assert.equal(plan.totalDuration, 8n);
  assert.equal(plan.schedules.get("p1").isCritical, true);
  assert.equal(plan.schedules.get("p2").isCritical, true);
  assert.deepEqual(plan.criticalPath, ["s", "p1", "t"]);
});

test("handles disconnected components where non-first component defines totalDuration", () => {
  const plan = mustPlan([
    { id: "short", duration: 2n, deps: [] },
    { id: "long_a", duration: 5n, deps: [] },
    { id: "long_b", duration: 7n, deps: ["long_a"] },
  ]);
  assert.equal(plan.totalDuration, 12n);
  assert.equal(plan.schedules.get("short").slack, 10n);
  assert.equal(plan.schedules.get("short").isCritical, false);
  assert.deepEqual(plan.criticalPath, ["long_a", "long_b"]);
});

test("handles zero-duration milestone tasks on the critical path", () => {
  const plan = mustPlan([
    { id: "m0", duration: 0n, deps: [] },
    { id: "work", duration: 5n, deps: ["m0"] },
    { id: "m1", duration: 0n, deps: ["work"] },
  ]);
  assert.equal(plan.totalDuration, 5n);
  assert.deepEqual(plan.criticalPath, ["m0", "work", "m1"]);
  assert.deepEqual(plan.layers, [["m0"], ["work"], ["m1"]]);
});

test("computes multi-layer DAG where longest hop count differs from longest duration", () => {
  // Hop depth of d via a->b->c->d is layer 3, even though direct edge e(100)->d drives duration!
  const plan = mustPlan([
    { id: "a", duration: 1n, deps: [] },
    { id: "b", duration: 1n, deps: ["a"] },
    { id: "c", duration: 1n, deps: ["b"] },
    { id: "e", duration: 100n, deps: [] },
    { id: "d", duration: 10n, deps: ["c", "e"] },
  ]);
  assert.deepEqual(plan.layers, [["a", "e"], ["b"], ["c"], ["d"]]);
  assert.equal(plan.totalDuration, 110n);
  assert.deepEqual(plan.criticalPath, ["e", "d"]);
  assert.equal(plan.schedules.get("c").slack, 97n);
});

test("handles all-zero-duration DAG cleanly", () => {
  const plan = mustPlan([
    { id: "a", duration: 0n, deps: [] },
    { id: "b", duration: 0n, deps: ["a"] },
  ]);
  assert.equal(plan.totalDuration, 0n);
  assert.deepEqual(plan.criticalPath, ["a", "b"]);
  assert.equal(plan.schedules.get("a").isCritical, true);
  assert.equal(plan.schedules.get("b").isCritical, true);
});

test("schedules map keys are sorted in deterministic UTF-8 order", () => {
  const plan = mustPlan([
    { id: "z", duration: 1n, deps: [] },
    { id: "m", duration: 1n, deps: [] },
    { id: "a", duration: 1n, deps: [] },
  ]);
  assert.deepEqual(Array.from(plan.schedules.keys()), ["a", "m", "z"]);
});
