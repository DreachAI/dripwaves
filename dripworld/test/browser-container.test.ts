import assert from "node:assert/strict";
import { accessSync, constants, readFileSync } from "node:fs";
import { test } from "node:test";

const PINNED_PLAYWRIGHT = "1.64.1";

function read(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

function servicesOf(compose: string): Record<string, string> {
  const result: Record<string, string> = {};
  let name: string | undefined;
  let lines: string[] = [];
  for (const line of compose.split(/\r?\n/)) {
    const match = /^  ([a-z0-9_-]+):\s*$/.exec(line);
    if (match) {
      if (name) result[name] = lines.join("\n");
      name = match[1];
      lines = [line];
    } else if (name) {
      lines.push(line);
    }
  }
  if (name) result[name] = lines.join("\n");
  return result;
}

test("Playwright 1.64.1 is a pinned production dependency synced with package-lock.json", () => {
  const pkg = JSON.parse(read("../package.json")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkg.dependencies?.playwright, PINNED_PLAYWRIGHT);
  assert.equal(pkg.devDependencies?.playwright, undefined);

  const lock = JSON.parse(read("../package-lock.json")) as {
    packages?: Record<string, { version?: string; dev?: boolean; dependencies?: Record<string, string> }>;
  };
  assert.equal(lock.packages?.[""]?.dependencies?.playwright, PINNED_PLAYWRIGHT);
  const pw = lock.packages?.["node_modules/playwright"];
  assert.equal(pw?.version, PINNED_PLAYWRIGHT);
  assert.ok(!pw?.dev, "playwright must be a production dependency in package-lock.json");
  const core = lock.packages?.["node_modules/playwright-core"]
    ?? lock.packages?.["node_modules/playwright/node_modules/playwright-core"];
  assert.equal(core?.version, PINNED_PLAYWRIGHT);
  assert.ok(!core?.dev, "playwright-core must be a production dependency in package-lock.json");
});

test("Dockerfile installs Chromium and system deps at build time in a shared path for any UID", () => {
  const dockerfile = read("../image/Dockerfile");
  const envPos = dockerfile.indexOf("ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright");
  const installPos = dockerfile.indexOf("./node_modules/.bin/playwright install --with-deps chromium");
  const ciPos = dockerfile.indexOf("npm ci --omit=dev");
  assert.ok(envPos >= 0, "PLAYWRIGHT_BROWSERS_PATH must be pinned outside /root");
  assert.ok(ciPos >= 0 && ciPos < installPos, "local playwright CLI must run after production npm ci");
  assert.ok(envPos < installPos, "PLAYWRIGHT_BROWSERS_PATH must be set before installing Chromium");
  assert.match(dockerfile, /chmod -R a\+rX "\$PLAYWRIGHT_BROWSERS_PATH"/);
  assert.match(dockerfile, /rm -rf \/var\/lib\/apt\/lists\/\*/);
  assert.doesNotMatch(dockerfile, /npx\s+playwright|remote-debugging-port|LD_PRELOAD|FAKETIME_/);
});

test("compose isolates browser.env to web and world, configures /tmp home, and preserves no-network config", () => {
  const compose = read("../compose.yaml");
  const services = servicesOf(compose);
  assert.deepEqual(Object.keys(services).sort(), ["blob", "postgres", "web", "worker", "world"]);

  assert.doesNotMatch(compose, /network_mode:\s*host|^\s*ports:|^\s*networks:|remote-debugging-port|WORKOS_/m);
  assert.match(services.postgres, /network_mode:\s*none/);
  for (const name of ["blob", "web", "worker", "world"]) {
    assert.match(services[name], /network_mode:\s*service:postgres/);
  }

  for (const name of ["web", "world"]) {
    assert.match(services[name], /path:\s*\.\/run\/browser\.env\n\s+required:\s*false/);
  }
  for (const name of ["postgres", "blob", "worker"]) {
    assert.doesNotMatch(services[name], /browser\.env/);
  }

  assert.match(services.web, /\.\/run\/keys\.env/);
  assert.match(services.worker, /\.\/run\/keys\.env/);
  assert.doesNotMatch(services.world, /keys\.env/);
  assert.doesNotMatch(services.world, /LD_PRELOAD|FAKETIME_|NODE_OPTIONS/);
  assert.match(services.world, /user:\s*"\$\{DW_UID\}:\$\{DW_GID\}"/);
  assert.match(services.world, /HOME:\s*\/tmp\b/);
  assert.match(services.world, /init:\s*true/);
  assert.match(services.world, /shm_size:\s*\S+/);
});

test("container Chromium launches headless under the runtime UID with /tmp home",
  { skip: process.env.DW_BROWSER_CONTAINER_TEST !== "1" }, async () => {
    assert.equal(process.env.HOME, "/tmp");
    const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
    assert.equal(browsersPath, "/ms-playwright");
    accessSync(browsersPath, constants.R_OK | constants.X_OK);
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent("<h1>ok</h1>");
      assert.equal(await page.textContent("h1"), "ok");
    } finally {
      await browser.close();
    }
  });
