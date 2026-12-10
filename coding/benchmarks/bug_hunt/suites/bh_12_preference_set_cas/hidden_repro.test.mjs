import assert from "node:assert/strict";
import { PreferenceStore, VersionConflict } from "./src/store.ts";

const prefs = { topics: ["billing", "metrics"], channel: "email", delivery: "digest" };
const fixture = (prepare) => {
  const store = new PreferenceStore(prepare);
  return { store, initial: store.initialize("desk", prefs) };
};

export default [
  ["duplicate-topics", async () => {
    const { store, initial } = fixture();
    await assert.rejects(store.replace("desk", { ...initial, topics: ["billing", "billing"] }, prefs), VersionConflict);
    const accepted = await store.replace("desk", { ...initial, topics: ["metrics", "billing", "metrics"] }, prefs);
    assert.equal(accepted.version, 2);
  }],
  ["revision-fence", async () => {
    let release;
    const ready = new Promise((resolve) => { release = resolve; });
    const { store, initial } = fixture(() => ready);
    const one = store.replace("desk", initial, { ...prefs, topics: ["first"] });
    const two = store.replace("desk", initial, { ...prefs, topics: ["second"] });
    release();
    const [first, second] = await Promise.allSettled([one, two]);
    assert.deepEqual([first.status, second.status], ["fulfilled", "rejected"]);
    assert.ok(second.reason instanceof VersionConflict);
    assert.deepEqual(store.get("desk").topics, ["first"]);
  }],
  ["rejected-mutation", async () => {
    const { store, initial } = fixture();
    await assert.rejects(store.replace("desk", initial, { ...prefs, channel: "dashboard", topics: ["new"] }), /email/);
    assert.deepEqual(store.get("desk"), initial);
    assert.equal(store.subscriptions("new").length, 0);
  }],
];
