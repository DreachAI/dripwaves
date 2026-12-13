import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { BrowserContext } from "playwright";
import { adapter, login, prepare } from "../browser/login.ts";
import type { RunConfig } from "../contract.ts";

test("prepare refuses checkouts and unknown adapter versions without writing", async t => {
  const root = await mkdtemp(join(tmpdir(), "dw-archive-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "run/source");
  const file = join(source, "apps/web/adapters/workos.ts");
  await mkdir(join(source, "apps/web/adapters"), { recursive: true });
  await writeFile(file, "unchanged");
  await assert.rejects(prepare(source), /disposable/);
  await mkdir(join(root, "browser"));
  const copy = join(root, "browser/login.mts");
  await copyFile(new URL("../browser/login.ts", import.meta.url), copy);
  const local = await import(copy);
  await writeFile(join(source, ".git"), "gitdir: elsewhere");
  await assert.rejects(local.prepare(source), /checkout/);
  await rm(join(source, ".git"));
  await assert.rejects(local.prepare(source), /pinned/);
  assert.equal(await readFile(file, "utf8"), "unchanged");
});

test("only the local browser cookie opens the fixed synthetic session", async t => {
  const root = await mkdtemp(join(tmpdir(), "dw-login-"));
  const previous = process.env;
  t.after(async () => {
    process.env = previous;
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, "site.ts"), `export function cookiesOf(req) {
    return new Map((req.headers.get("cookie") ?? "").split("; ").map(pair => pair.split("=")));
  }`);
  await writeFile(join(root, "adapter.mts"), adapter);
  const { load, signIn, callback } = await import(join(root, "adapter.mts"));
  const publicUrl = "http://127.0.0.1:3100";
  const email = "maya.chen@clearwater-talent.example";
  const value = "a".repeat(64);
  process.env = {
    HOST: "127.0.0.1", PGHOST: "127.0.0.1", PUBLIC_URL: publicUrl,
    DRIP_SHA: JSON.parse(await readFile(new URL("../pin.json", import.meta.url), "utf8")).sha,
    DW_BROWSER_EMAIL: email, DW_BROWSER_TICKET: value,
  };
  let cookies: Parameters<BrowserContext["addCookies"]>[0] = [];
  const context = { addCookies: async (items: typeof cookies) => { cookies = items; } } as BrowserContext;
  await login(context, { publicUrl } as RunConfig);
  assert.deepEqual(cookies, [{ name: "dw-browser", value, url: publicUrl, httpOnly: true, sameSite: "Strict" }]);
  const cookie = `dw-browser=${value}`;
  const signed = async (headers: Record<string, string>, url = publicUrl) => (await load(new Request(url, { headers }))).signed;
  const now = Date.now();
  const caller = await load(new Request(publicUrl, { headers: { cookie } }));
  assert.deepEqual(caller.signed, { email, emailVerified: true });
  assert.ok(caller.expiresAt instanceof Date);
  assert.ok(caller.expiresAt.getTime() >= now + 900_000 && caller.expiresAt.getTime() <= Date.now() + 900_000);
  assert.equal(await signed({}), null);
  assert.equal(await signed({ cookie: "dw-browser=wrong" }), null);
  assert.equal(await signed({ cookie, origin: "https://search.test" }), null);
  assert.equal(await signed({ cookie }, "https://search.test"), null);
  await assert.rejects(login(context, { publicUrl: "https://search.test" } as RunConfig));
  for (const [key, bad] of Object.entries({
    HOST: "0.0.0.0", PGHOST: "remote", PUBLIC_URL: "https://search.test", DRIP_SHA: "",
    DW_BROWSER_EMAIL: "maya.chen@example.com", DW_BROWSER_TICKET: "",
  })) {
    const saved = process.env[key]!;
    process.env[key] = bad;
    assert.equal(await signed({ cookie }), null);
    process.env[key] = saved;
  }
  assert.equal((await signIn()).status, 403);
  assert.equal((await callback()).status, 403);
});
