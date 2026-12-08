import assert from "node:assert/strict";
import { DraftRepository, RevisionConflict } from "./src/repository.ts";

function fixture(preflight) {
  const repo = new DraftRepository(preflight);
  const initial = repo.create("release", { title: "Release notes", labels: ["weekly"], status: "draft" });
  return { repo, initial };
}

export default [
  ["a new draft starts at revision one", () => assert.equal(fixture().initial.revision, 1)],
  ["updating the title increments the revision", async () => {
    const { repo, initial } = fixture();
    const saved = await repo.save("release", initial, { title: " Published notes " });
    assert.deepEqual([saved.revision, saved.title], [2, "Published notes"]);
  }],
  ["a draft may be scheduled and published in sequence", async () => {
    const { repo, initial } = fixture();
    const scheduled = await repo.save("release", initial, { status: "scheduled" });
    assert.equal((await repo.save("release", scheduled, { status: "published" })).status, "published");
  }],
  ["a stale revision is rejected", async () => {
    const { repo, initial } = fixture();
    await repo.save("release", initial, { title: "New" });
    await assert.rejects(repo.save("release", initial, { title: "Stale" }), RevisionConflict);
  }],
  ["a different expected label set is rejected", async () => {
    const { repo, initial } = fixture();
    await assert.rejects(repo.save("release", { ...initial, labels: ["daily"] }, {}), RevisionConflict);
  }],
  ["the stored label order is canonical", async () => {
    const { repo, initial } = fixture();
    const saved = await repo.save("release", initial, { labels: ["weekly", " urgent "] });
    assert.deepEqual(saved.labels, ["urgent", "weekly"]);
  }],
  ["preflight failure leaves the revision untouched", async () => {
    const { repo, initial } = fixture(async () => { throw new Error("offline"); });
    await assert.rejects(repo.save("release", initial, { title: "Not saved" }), /offline/);
    assert.deepEqual(repo.read("release"), initial);
  }],
  ["reads do not share mutable label arrays", () => {
    const { repo, initial } = fixture();
    initial.labels.push("external");
    assert.deepEqual(repo.read("release").labels, ["weekly"]);
  }],
];
