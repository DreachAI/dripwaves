import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { configOf, main, offsetAt, scrubEnv } from "../cli.ts";
import { mintKeys, validateKeys } from "../boot/keys.ts";
import { stressScenario, stressWorld } from "../image/run.ts";
import { assertIsolation } from "../image/isolation.mjs";
import { generate } from "../scenario/generate.ts";
import { assemble } from "../world/main.ts";
import type { World } from "../contract.ts";

test("fresh run credentials have the pinned providers' formats and a matching sealing pair", () => {
  const a = mintKeys();
  const b = mintKeys();
  validateKeys(a, {});
  assert.notEqual(a.env.TWILIO_ACCOUNT_SID, b.env.TWILIO_ACCOUNT_SID);
  assert.match(a.env.TWILIO_ACCOUNT_SID, /^AC[0-9a-f]{32}$/);
  assert.match(a.env.TWILIO_API_KEY_SID, /^SK[0-9a-f]{32}$/);
  for (const name of ["EMAIL_UNSUBSCRIBE_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
    "MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"]) {
    assert.match(a.env[name], /^dwsbx-[0-9a-f]{64}$/);
    assert.notEqual(a.env[name], b.env[name]);
  }
  assert.equal(new Set(a.teammateKeys).size, 3);
  for (const key of a.teammateKeys) assert.match(key, /^drip_[\w-]{43}$/);
  const privateKey = createPrivateKey({ key: Buffer.from(a.env.SECRET_PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" });
  assert.ok((privateKey.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048);
  assert.equal(createPublicKey(privateKey).export({ format: "der", type: "spki" }).toString("base64"), a.env.SECRET_PUBLIC_KEY);
});

test("boot refuses live, unknown or cross-run credentials, including convincing sandbox prefixes", () => {
  const a = mintKeys();
  const b = mintKeys();
  assert.throws(() => validateKeys(a, { KEY_VAULT_URL: "https://example.invalid" }));
  assert.throws(() => validateKeys(a, { IDENTITY_ENDPOINT: "http://127.0.0.1" }));
  assert.throws(() => validateKeys(a, { STORED_TWILIO_AUTH_TOKEN: b.env.STORED_TWILIO_AUTH_TOKEN }));
  assert.throws(() => validateKeys(a, { OPENAI_API_KEY: "dwsbx-not-this-run" }));
  assert.throws(() => validateKeys({ ...a, env: { ...a.env, SECRET_PUBLIC_KEY: b.env.SECRET_PUBLIC_KEY } }, {}));
  assert.throws(() => validateKeys({ ...a, teammateKeys: [a.teammateKeys[0], a.teammateKeys[0], a.teammateKeys[2]] }, {}));
  assert.throws(() => validateKeys(a, { STORED_TWILIO_AUTH_TOKEN: a.env.STORED_TWILIO_AUTH_TOKEN }));
  assert.throws(() => validateKeys(a, { IDENTITY_ENDPOINT: "" }));
  assert.throws(() => validateKeys(a, { GOOGLE_CLIENT_ID: "real-client" }));
  const child = scrubEnv({ PATH: "/bin", OPENAI_API_KEY: "real", KEY_VAULT_URL: "https://example.invalid",
    IDENTITY_ENDPOINT: "http://example.invalid", GOOGLE_CLIENT_ID: "real-client" });
  assert.deepEqual(child, { PATH: "/bin" });
  validateKeys(a, child);
});

test("the stack shares one network-free namespace and keeps provider secrets out of its build", () => {
  const compose = readFileSync(new URL("../compose.yaml", import.meta.url), "utf8");
  const ignore = readFileSync(new URL("../.dockerignore", import.meta.url), "utf8");
  const cli = readFileSync(new URL("../cli.ts", import.meta.url), "utf8");
  assert.match(compose, /network_mode:\s*none/);
  assert.equal((compose.match(/network_mode:\s*service:postgres/g) ?? []).length, 4);
  assert.doesNotMatch(compose, /network_mode:\s*host|^\s*ports:|^\s*networks:/m);
  assert.match(compose, /127\.0\.0\.1:3100\/mcp/);
  assert.match(compose, /127\.0\.0\.1:3103\/workers\?comp=list/);
  assert.match(compose, /blob:\s*\{\s*condition:\s*service_healthy/);
  assert.match(compose, /web:\s*\{\s*condition:\s*service_healthy/);
  assert.match(compose, /FAKETIME_TIMESTAMP_FILE:\s*\/clock\/offset/);
  assert.match(compose, /NODE_OPTIONS:\s*--import=\/dw\/intercept\.mjs/);
  assert.match(compose, /user:\s*"\$\{DW_UID\}:\$\{DW_GID\}"/);
  assert.match(ignore, /^run$/m);
  assert.match(cli, /\/dw\/image\/isolation\.mjs/);
  assert.match(cli, /BASE_IMAGE=\$\{project\}-base/);
});

test("runtime isolation rejects external sockets in the world namespace",
  { skip: process.env.DW_STACK_ISOLATION_TEST !== "1" }, assertIsolation);

test("models are offline unless a credential-free loopback URL is explicitly selected", () => {
  assert.deepEqual(configOf({}).model, { kind: "script" });
  assert.throws(() => configOf({ mode: "ai" }), /requires --model-url/);
  assert.deepEqual(configOf({ mode: "ai", "model-url": "http://127.0.0.1:8080/v1" }).model,
    { kind: "local", url: "http://127.0.0.1:8080/v1" });
  assert.equal(configOf({ "model-url": "http://[::1]:8080/v1" }).model.kind, "local");
  assert.equal(configOf({ "model-url": "https://localhost:8080/v1" }).model.kind, "local");
  for (const url of ["https://example.com/v1", "http://192.168.1.2/v1", "http://user:pass@localhost/v1",
    "http://localhost/v1?token=secret", "http://localhost/v1#secret", "http://localhost:8080",
    "file:///tmp/model"]) {
    assert.throws(() => configOf({ "model-url": url }), /loopback/);
  }
});

test("offsets retain their sign when the epoch is before or after wall time", () => {
  assert.equal(offsetAt(1000, 2500), "-1.500s\n");
  assert.equal(offsetAt(2500, 1000), "+1.500s\n");
  assert.equal(offsetAt(1000, 1000), "+0.000s\n");
});

test("stress chaos changes each probability, not the delay duration", () => {
  const scenario = generate(1, configOf({}, true).epoch, 90);
  const original = { ...scenario.chaos };
  const changed = stressScenario(scenario, 0.2);
  assert.deepEqual(changed.chaos, { duplicate: 0.2, reorder: 0.2, ambiguousCreate: 0.2,
    hook503: 0.2, rate429: 0.2, delayMaxS: original.delayMaxS });
  assert.deepEqual(scenario.chaos, original);
  assert.equal(configOf({}, true).epoch, "2026-01-05T18:00:00.000Z");
  assert.equal(configOf({ epoch: "2026-01-06T18:00:00.000Z" }, true).epoch, "2026-01-06T18:00:00.000Z");
  assert.equal(configOf({}).epoch, "2026-01-01T00:00:00.000Z");
});

test("stress runs the world concurrently and stops it when the driver settles", async () => {
  let finish: () => void = () => {};
  const actions: string[] = [];
  const world = {
    run: () => { actions.push("run"); return new Promise<void>((resolve) => { finish = resolve; }); },
    stop: async () => { actions.push("stop"); finish(); },
  } as World;
  const report = { checks: { ok: true }, hookP95Ms: 1, callsPerMinute: 2 };
  assert.deepEqual(await stressWorld(world, async () => { actions.push("drive"); return report; }), report);
  assert.deepEqual(actions, ["run", "drive", "stop"]);
  await assert.rejects(stressWorld(world, async () => { throw new Error("driver failed"); }), /driver failed/);
  assert.equal(actions.at(-1), "stop");
});

test("a stress world without teammates does not jump over driver startup", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dw-stack-"));
  try {
    const config = { ...configOf({}, true), runDir: dir };
    const scenario = generate(config.seed, config.epoch, config.days);
    let jumps = 0;
    const world = assemble(config, scenario, {
      clock: () => ({ now: () => new Date(config.epoch), quiescent: async () => true,
        jump: async () => { jumps++; } }),
      decide: () => async () => [],
      email: async () => {},
      phone: async () => {},
    });
    world.ports.schedule(new Date(Date.parse(config.epoch) + 86_400_000).toISOString(), () => {});
    const running = world.run();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await world.stop();
    await running;
    assert.equal(jumps, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the score role is non-superuser, read-only and can see RLS-protected rows", () => {
  const sql = readFileSync(new URL("../image/init.sql", import.meta.url), "utf8");
  assert.match(sql, /create role dw_score login nosuperuser nocreatedb nocreaterole noinherit nobypassrls/i);
  assert.match(sql, /grant select on all tables in schema public to dw_score/i);
  assert.match(sql, /for select to dw_score using \(true\)/i);
  assert.doesNotMatch(sql, /grant (insert|update|delete|all)\b[^;]*to dw_score/i);
});

// Run only against the disposable stack inside its network namespace.
test("score database privileges and RLS", { skip: !process.env.DW_STACK_SCORE_TEST_DATABASE_URL }, async () => {
  const address = new URL(process.env.DW_STACK_SCORE_TEST_DATABASE_URL!);
  assert.equal(address.protocol, "postgres:");
  assert.equal(address.hostname, "127.0.0.1");
  assert.equal(address.port, "3102");
  assert.equal(address.pathname, "/postgres");
  address.username = "dw_score";
  address.password = "";
  const { default: postgres } = await import("postgres");
  const sql = postgres(address.href, { max: 1 });
  try {
    const [role] = await sql<{ name: string; superuser: boolean; bypass: boolean; member: boolean;
      can_read: boolean; can_write: boolean; can_call: boolean }[]>`
      select current_user as name, r.rolsuper as superuser, r.rolbypassrls as bypass,
        pg_has_role(current_user, 'app', 'member') as member,
        has_table_privilege(current_user, 'workspace', 'select') as can_read,
        has_table_privilege(current_user, 'workspace', 'update') as can_write,
        has_function_privilege(current_user, 'stamp_sign_in(text)', 'execute') as can_call
      from pg_roles r where r.rolname = current_user`;
    assert.deepEqual(role, { name: "dw_score", superuser: false, bypass: false, member: false,
      can_read: true, can_write: false, can_call: false });
    const [row] = await sql<{ count: number }[]>`select count(*)::int as count from workspace`;
    assert.ok(row.count > 0, "the bootstrap workspace is visible despite tenant RLS");
  } finally {
    await sql.end();
  }
});

test("CLI rejects unsafe or malformed commands before starting a stack", async () => {
  await assert.rejects(main(["stress", "other"]), /stress dialer/);
  await assert.rejects(main(["run", "--mode", "live"]), /invalid mode/);
  await assert.rejects(main(["run", "--seed", "1", "--seed", "2"]), /duplicate/);
  await assert.rejects(main(["stress", "dialer", "--chaos", "1.1"]), /invalid chaos/);
  await assert.rejects(main(["run", "--unknown", "x"]), /unknown option/);
});
