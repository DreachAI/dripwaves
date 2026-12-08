import assert from "node:assert/strict";
import { DraftRepository, RevisionConflict } from "./src/repository.ts";

function fixture(preflight) {
  const repo = new DraftRepository(preflight);
  const initial = repo.create("one", { title: "Original", labels: ["blue", "green"], status: "draft" });
  return { repo, initial };
}

export default [
  ["label-set", async () => {
    const { repo, initial } = fixture();
    const outcome = await repo.save("one", { ...initial, labels: ["green", "blue", "blue"] },
      { title: "Revised" }).catch((error) => error);
    assert.equal(outcome.title, "Revised");
    await assert.rejects(repo.save("one", { ...outcome, labels: ["blue", "blue"] }, {}), RevisionConflict);
  }],
  ["concurrent-save", async () => {
    let resume;
    const preflight = new Promise((resolve) => { resume = resolve; });
    const { repo, initial } = fixture(() => preflight);
    const first = repo.save("one", initial, { title: "First" });
    const second = repo.save("one", initial, { title: "Second" });
    resume();
    const outcomes = await Promise.allSettled([first, second]);
    assert.deepEqual(outcomes.map((outcome) => outcome.status), ["fulfilled", "rejected"]);
    assert.ok(outcomes[1].reason instanceof RevisionConflict);
    assert.equal(repo.read("one").title, "First");
  }],
  ["partial-mutation", async () => {
    const { repo, initial } = fixture();
    await assert.rejects(repo.save("one", initial, { title: "Not applied", status: "published" }), RangeError);
    assert.deepEqual(repo.read("one"), initial);
  }],
];
