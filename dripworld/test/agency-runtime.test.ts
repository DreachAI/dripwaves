import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { plan } from "../boot/agency.ts";
import { browseOf, browserFiles, configOf, main, workspaceOf } from "../cli.ts";
import { agencyWorkspace, coldStart, finishRun } from "../image/run.ts";
import { generate } from "../scenario/generate.ts";
import type { snapshot } from "../score/agency.ts";

type AgencyBaseline = Awaited<ReturnType<typeof snapshot>>;

test("agency workspace is opt-in for browse and staged browser up with no extra goal hints", async () => {
  assert.equal(workspaceOf({}), "cold");
  assert.equal(workspaceOf({ workspace: "cold" }), "cold");
  assert.equal(workspaceOf({ workspace: "agency" }), "agency");
  assert.deepEqual(browseOf({ workspace: "agency" }), browseOf({}));
  assert.equal(browseOf({ workspace: "agency" }).goal, "You work at a staffing agency. Run your desk.");

  await assert.rejects(main(["browse", "--workspace", "agency", "--epoch", "bad"]), /invalid epoch/);
  await assert.rejects(main(["up", "--driver", "manual", "--workspace", "agency", "--epoch", "bad"]), /invalid epoch/);

  for (const args of [
    ["run", "--workspace", "agency"],
    ["desk", "--workspace", "agency"],
    ["stress", "dialer", "--workspace", "agency"],
    ["up", "--workspace", "agency"],
    ["up", "--leads", "1", "--workspace", "agency"],
  ]) {
    await assert.rejects(main(args), /unknown option/);
  }
  for (const args of [
    ["browse", "--workspace", "warm"],
    ["browse", "--workspace", " "],
    ["up", "--driver", "manual", "--workspace", "warm"],
  ]) {
    await assert.rejects(main(args), /invalid workspace/);
  }
  await assert.rejects(main(["browse", "--workspace", "cold", "--workspace", "agency"]), /duplicate/);
});

test("private agency.json flag is persisted only for agency browse and ignored by non-browse modes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dw-agency-flag-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = configOf({ seed: "1" }, false, true);
  const browse = browseOf({});

  await browserFiles(dir, config, browse);
  assert.deepEqual(readdirSync(dir).sort(), ["browse.json", "browser.env"]);
  assert.equal(await agencyWorkspace(dir, "browse"), false);

  await browserFiles(dir, config, browse, "agency");
  assert.deepEqual(readdirSync(dir).sort(), ["agency.json", "browse.json", "browser.env"]);
  assert.equal(statSync(join(dir, "agency.json")).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "agency.json"), "utf8")), { workspace: "agency" });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "browse.json"), "utf8")), browse);

  assert.equal(await agencyWorkspace(dir, "browse"), true);
  for (const mode of ["run", "desk", "stress", undefined]) {
    assert.equal(await agencyWorkspace(dir, mode), false);
  }

  writeFileSync(join(dir, "agency.json"), JSON.stringify({ workspace: "cold" }) + "\n");
  await assert.rejects(agencyWorkspace(dir, "browse"), /invalid agency flag/);
  assert.equal(await agencyWorkspace(dir, "run"), false);

  await browserFiles(dir, config, browse, "cold");
  assert.deepEqual(readdirSync(dir).sort(), ["browse.json", "browser.env"]);
  assert.equal(await agencyWorkspace(dir, "browse"), false);
});

test("agency plan runs after coldStart, keeping referrals empty and warming only known CRM people", () => {
  const epoch = "2026-01-01T00:00:00.000Z";
  const scenario = generate(1, epoch, 1);
  assert.ok(scenario.referrals.length > 0);
  coldStart(scenario);
  assert.deepEqual(scenario.referrals, []);
  assert.ok(scenario.people.every((p) => !p.private.warm));

  const agency = plan(scenario);
  assert.deepEqual(scenario.referrals, []);
  const warmIds = new Set(scenario.people.filter((p) => p.private.warm).map((p) => p.id));
  const expectedWarm = new Set(agency.jobs.flatMap((j) => [j.contact.id, ...j.shortlist.slice(0, 8).map((p) => p.id)]));
  assert.deepEqual(warmIds, expectedWarm);
  assert.ok(warmIds.size > 0 && warmIds.size < scenario.people.length);
});

test("agency browse finishes with before/after report instead of regular scoring or viewer score publication", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dw-agency-finish-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "watch"), { mode: 0o700 });
  const config = { ...configOf({ seed: "1" }, false, true), runDir: dir };
  const baseline: AgencyBaseline = new Map([["person:1", { area: "bench", state: "candidate:active" }]]);
  const calls: string[] = [];

  await finishRun(config, true, baseline, {
    report: async (cfg, base) => {
      calls.push("report");
      assert.equal(cfg, config);
      assert.equal(base, baseline);
    },
    score: async () => {
      calls.push("score");
      return { total: 99 };
    },
  });
  assert.deepEqual(calls, ["report"]);
  assert.equal(existsSync(join(dir, "watch/score.json")), false);

  await finishRun(config, true, undefined, {
    report: async () => { calls.push("report"); },
    score: async (cfg) => {
      calls.push("score");
      assert.equal(cfg.databaseUrl, "postgres://dw_score@127.0.0.1:3102/postgres");
      return { total: 42 };
    },
  });
  assert.deepEqual(calls, ["report", "score"]);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "watch/score.json"), "utf8")), { total: 42 });
});
