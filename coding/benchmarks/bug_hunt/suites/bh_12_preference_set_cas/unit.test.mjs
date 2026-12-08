import assert from "node:assert/strict";
import { PreferenceStore, VersionConflict } from "./src/store.ts";

const prefs = (update = {}) => ({ topics: ["incidents", "deployments"], channel: "email", delivery: "digest", ...update });
function fixture(prepare) {
  const store = new PreferenceStore(prepare);
  return { store, initial: store.initialize("team", prefs()) };
}

export default [
  ["initial version is one", () => assert.equal(fixture().initial.version, 1)],
  ["initial topics are trimmed and sorted", () => {
    const profile = new PreferenceStore().initialize("team", prefs({ topics: [" x", " a "] }));
    assert.deepEqual(profile.topics, ["a", "x"]);
  }],
  ["expected topic order does not matter", async () => {
    const { store, initial } = fixture();
    const profile = await store.replace("team", { ...initial, topics: [...initial.topics].reverse() }, prefs());
    assert.equal(profile.version, 2);
  }],
  ["a sequential stale snapshot conflicts", async () => {
    const { store, initial } = fixture();
    await store.replace("team", initial, prefs());
    await assert.rejects(store.replace("team", initial, prefs()), VersionConflict);
  }],
  ["mismatching distinct topics conflict", async () => {
    const { store, initial } = fixture();
    await assert.rejects(store.replace("team", { ...initial, topics: ["system", "ops"] }, prefs()), VersionConflict);
  }],
  ["off profiles are not returned as subscribers", async () => {
    const { store, initial } = fixture();
    await store.replace("team", initial, prefs({ delivery: "off" }));
    assert.deepEqual(store.subscriptions("incidents"), []);
  }],
  ["digest subscribers are returned as snapshots", () => {
    const { store } = fixture();
    store.initialize("desk", prefs({ channel: "dashboard", delivery: "immediate" }));
    const recipients = store.subscriptions("incidents", { delivery: "digest" });
    assert.deepEqual(recipients.map((row) => row.id), ["team"]);
    recipients[0].topics.push("external");
    assert.equal(store.get("team").topics.includes("external"), false);
  }],
  ["preparation failure does not commit", async () => {
    const { store, initial } = fixture(async () => { throw new Error("not ready"); });
    await assert.rejects(store.replace("team", initial, prefs({ topics: ["new"] })), /not ready/);
    assert.deepEqual(store.get("team"), initial);
  }],
  ["initialization rejects an unsupported delivery mode", () =>
    assert.throws(() => new PreferenceStore().initialize("team", prefs({ channel: "dashboard" })), /email/)],
  ["immediate dashboard delivery is supported", async () => {
    const { store, initial } = fixture();
    const profile = await store.replace("team", initial, prefs({ channel: "dashboard", delivery: "immediate" }));
    assert.equal(profile.channel, "dashboard");
  }],
  ["deactivated delivery can have no topics", async () => {
    const { store, initial } = fixture();
    const profile = await store.replace("team", initial, prefs({ topics: [], delivery: "off" }));
    assert.deepEqual(profile.topics, []);
  }],
  ["duplicate profile ids are refused", () => assert.throws(() => fixture().store.initialize("team", prefs()))],
];
