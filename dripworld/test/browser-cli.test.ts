import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { browseOf, browserFiles, configOf, main, scrubEnv } from "../cli.ts";
import { generate } from "../scenario/generate.ts";

test("only browser stacks default to today's epoch and one day of rules", () => {
  const before = Date.now();
  const config = configOf({}, false, true);
  assert.ok(Date.parse(config.epoch) >= before && Date.parse(config.epoch) <= Date.now());
  assert.equal(config.days, 1);
  assert.equal(config.mode, "rules");
  assert.equal(configOf({}).days, 90);
  const explicit = configOf({ days: "3", epoch: configOf({}).epoch }, false, true);
  assert.equal(explicit.days, 3);
  assert.equal(explicit.epoch, configOf({}).epoch);
  assert.deepEqual(browseOf({}), {
    driver: "manual", seat: "human", goal: "You work at a staffing agency. Run your desk.", steps: 40, seconds: 900,
  });
});

test("browser flags and deadlines are validated before stack startup", async () => {
  await assert.rejects(main(["run", "--driver", "manual"]), /unknown option/);
  await assert.rejects(main(["stress", "dialer", "--seat", "worker"]), /unknown option/);
  await assert.rejects(main(["up", "--steps", "5"]), /unknown option/);
  await assert.rejects(main(["browse", "--leads", "1"]), /unknown option/);
  await assert.rejects(main(["up", "--driver", "remote"]), /invalid driver/);
  await assert.rejects(main(["browse", "--driver", "manual", "--driver", "vision"]), /duplicate/);
  for (const [name, value] of [["seat", "admin"], ["goal", " "], ["steps", "0"], ["seconds", "1.5"], ["seconds", "2147484"]]) {
    await assert.rejects(main(["browse", `--${name}`, value]), new RegExp(`invalid ${name}`));
  }
  await assert.rejects(main(["browse", "--model-url", "https://provider.example/v1"]), /loopback/);
});

test("a private browser ticket is fresh, scoped to the seeded recruiter and absent from driver options", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dw-browser-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = configOf({ seed: "73" }, false, true);
  await browserFiles(dir, config);
  const env = () => readFileSync(join(dir, "browser.env"), "utf8");
  assert.equal(env(), "");
  assert.deepEqual(readdirSync(dir), ["browser.env"]);
  assert.deepEqual(scrubEnv({ DW_BROWSER_TICKET: "outside", DW_BROWSER_EMAIL: "outside", OPENAI_API_KEY: "outside" }), {});
  const options = browseOf({ driver: "vision", seat: "worker", steps: "6", seconds: "45", goal: "Review referrals" });
  await browserFiles(dir, config, options);
  const first = env();
  const [, recruiter] = generate(config.seed, config.epoch, config.days).agency.teammates;
  assert.ok(/^DW_BROWSER_TICKET=[a-f0-9]{64}\n/.test(first));
  assert.ok(first.endsWith(`\nDW_BROWSER_EMAIL=${recruiter.email}\n`));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "browse.json"), "utf8")), {
    driver: "vision", seat: "worker", steps: 6, seconds: 45, goal: "Review referrals",
  });
  assert.deepEqual(readdirSync(dir).sort(), ["browse.json", "browser.env"]);
  for (const name of ["browser.env", "browse.json"]) assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600);
  await browserFiles(dir, config, options);
  assert.ok(first !== env());
});
