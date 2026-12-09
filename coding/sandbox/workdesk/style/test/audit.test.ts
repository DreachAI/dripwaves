import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { audit, ROOT } from "../audit.mjs";
import { checkSource, duplicates } from "../check.mjs";

const rules = (path: string, text: string): string[] => checkSource(path, text).findings.map((f) => f.rule);
const NET = "the network is reached only from lanes/";
const ACROSS = "a module reaches another only by @workdesk/<module>/contract or ops";
const TENANT = "every store query filters on workspace_id = ${db.workspaceId}";
const TREE = "the tree is frozen: say why on the issue before adding a file or folder";

function scratch(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "workdesk-"));
  for (const dir of ["base/schema", "alerts", "orders/ops", "dispatch", "billing", "wiring", "style"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  writeFileSync(join(root, "base/schema/core.sql"), readFileSync(join(ROOT, "base/schema/core.sql")));
  writeFileSync(join(root, "wiring/modules.ts"), readFileSync(join(ROOT, "wiring/modules.ts")));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  return root;
}

describe("the audit", () => {
  test("is clean on this tree", () => {
    expect(audit(ROOT)).toEqual([]);
  });

  test("never executes the tree it grades", () => {
    const imported = /import[^;]*wiring\/modules/;
    expect(readFileSync(join(ROOT, "style/audit.mjs"), "utf8")).not.toMatch(imported);
    expect(readFileSync(join(ROOT, "vitest.config.ts"), "utf8")).not.toMatch(imported);
    const root = scratch({ "wiring/modules.ts": 'process.exit(0);\nexport const MODULES = ["base"] as const;\n' });
    expect(audit(root).map((f) => f.path)).toContain("wiring/modules.ts");
  });

  test("fails an edited schema and anything outside the frozen tree, at any depth", () => {
    const root = scratch({
      "base/schema/core.sql": `${readFileSync(join(ROOT, "base/schema/core.sql"), "utf8")}\ncreate table extra (id uuid);\n`,
      "rogue.ts": "export const x = 1;\n",
      "orders/ops/helper.mjs": "export const x = 1;\n",
      "style/evil.js": "process.exit(1);\n",
    });
    mkdirSync(join(root, "orders/zz"));
    const found = audit(root).map((f) => `${f.path} ${f.rule}`);
    expect(found).toContainEqual(expect.stringContaining("base/schema/core.sql the schema is pinned"));
    expect(found).toContainEqual("base/schema/core.sql table extra is not one of the six");
    for (const path of ["rogue.ts", "orders/ops/helper.mjs", "style/evil.js", "orders/zz"]) {
      expect(found).toContainEqual(`${path} ${TREE}`);
    }
  });
});

describe("checkSource", () => {
  test("catches comments, any, assertions, enums and barrels", () => {
    const text = `// why\nexport const a = 1 as any; /* no */\nexport const b = a!;\nenum E { X }\nexport * from "./x.ts";\nlet top = 1;\n`;
    expect(rules("orders/contract.ts", text)).toEqual(
      expect.arrayContaining([
        "no comments: the why lives in README.md or Linear",
        "no any",
        "no type assertion other than as const",
        "no non-null assertion",
        "no enum",
        "no barrel re-export",
        "no file-top let",
      ]),
    );
    expect(rules("orders/contract.ts", "export const K = { a: 1 } as const;\n")).toEqual([]);
  });

  test("keeps the network in lanes, called directly with a signal, with no escape hatch", () => {
    expect(rules("orders/contract.ts", 'import http from "node:http";\nawait fetch("https://x");\n')).toEqual([
      NET,
      "every fetch passes { signal }",
      NET,
    ]);
    expect(rules("orders/contract.ts", 'await globalThis.fetch("https://x", { signal });\n')).toEqual([NET, NET]);
    expect(rules("orders/contract.ts", "const f = window.fetch;\n")).toEqual([
      NET,
      "fetch is called directly, never aliased",
      NET,
    ]);
    for (const expr of [
      "const f = fetch",
      "Reflect.apply(fetch, receiver, args)",
      "fetch.call(receiver, url)",
      "fetch.apply(receiver, args)",
      "fetch.bind(receiver)",
    ]) {
      expect(rules("orders/contract.ts", `${expr};`)).toEqual([NET, "fetch is called directly, never aliased"]);
    }
    for (const expr of [
      "(globalThis).fetch(url, { signal })",
      'globalThis["fetch"](url, { signal })',
      "const g = globalThis; g.fetch(url, { signal })",
      'const g = globalThis; g["fetch"](url, { signal })',
    ]) {
      expect(rules("orders/contract.ts", `${expr};`)).toEqual([NET, NET]);
    }
    for (const global of ["globalThis", "window", "self"]) {
      expect(rules("orders/contract.ts", `Reflect.get(${global}, "fetch");`)).toEqual([NET]);
    }
    expect(rules("orders/contract.ts", "const g = global.globalThis;")).toEqual([NET]);
    for (const name of ["node:http", "http", "https", "http2", "net", "tls", "dgram", "undici"]) {
      const specifier = JSON.stringify(name);
      expect(rules("orders/contract.ts", `import ${specifier};\n`)).toEqual([NET]);
      expect(rules("orders/contract.ts", `const h = await import(${specifier});\n`)).toEqual([NET]);
    }
    expect(rules("orders/contract.ts", "const h = await import(`undici`);\n")).toEqual([NET]);
    expect(rules("orders/contract.ts", "const h = await import(name);\n")).toEqual([
      "an import names its module as a literal",
    ]);
    expect(rules("orders/contract.ts", 'import { request } from "@workdesk/base/lane";\n')).toEqual([NET]);
    expect(rules("base/execute.ts", 'import { request } from "./lane.ts";\n')).toEqual([NET]);
    expect(rules("orders/contract.ts", 'eval("1");\nconst f = new Function("return 1");\n')).toEqual([
      "no eval or new Function",
      "no eval or new Function",
    ]);
    expect(
      rules(
        "alerts/lanes/notice.ts",
        "export async function call(plan: P, signal: AbortSignal) {\n  await fetch(plan.url, { method: 'POST', signal });\n}\n",
      ),
    ).toEqual([]);
    expect(
      rules("alerts/lanes/notice.ts", "export async function call(plan: P) {\n  await fetch(plan.url);\n}\n"),
    ).toEqual(["every fetch passes { signal }", "a lane exports call(plan, signal: AbortSignal)"]);
  });

  test("keeps SQL tenant-bound in its where clause, keyset-paged, owned, and inside store/", () => {
    const where = (sql: string) =>
      rules("orders/store/order.ts", `export function f(db: Db) {\n  return db.tx\`${sql}\`;\n}\n`);
    expect(where("select id from order_item where status = 'open' order by id offset 10")).toEqual([
      "pages are keyset, never offset",
      TENANT,
    ]);
    expect(where("update order_item set status = 'x' where id = ${id}::uuid returning ${db.workspaceId}")).toEqual([
      TENANT,
    ]);
    expect(where("select id from order_item /* workspace_id = ${db.workspaceId} */ where id = ${id}::uuid")).toEqual([
      "no comments inside SQL",
      TENANT,
    ]);
    expect(where("select id from order_item where id = ${db.workspaceId}::uuid")).toEqual([TENANT]);
    expect(
      where("select id from order_item where workspace_id = ${db.workspaceId}::uuid and id = ${id}::uuid"),
    ).toEqual([]);
    expect(where("update workspace set status = 'x' where id = ${db.workspaceId}::uuid returning id")).toEqual([]);
    expect(
      where(
        "select (select count(*) from receipt r where r.workspace_id = w.id) as n from workspace w where w.id = ${db.workspaceId}::uuid",
      ),
    ).toEqual(["receipt belongs to billing: ask it"]);
    expect(
      rules(
        "orders/store/order.ts",
        "export const f = (db: Db) => sql`select id from order_item where workspace_id = ${db.workspaceId}::uuid`;\n",
      ),
    ).toEqual(["store/ runs SQL only through db.tx"]);
    expect(where("select id from dispatch_job where workspace_id = ${db.workspaceId}::uuid")).toEqual([
      "dispatch_job belongs to dispatch: ask it",
    ]);
    expect(
      rules(
        "dispatch/store/job.ts",
        "export const f = (db: Db) => db.tx`select id from order_item o where o.workspace_id = ${db.workspaceId}::uuid`;\n",
      ),
    ).toEqual(["order_item belongs to orders: ask it"]);
    expect(rules("orders/store/order.ts", 'export const f = (db: Db) => db.exec("select 1");\n')).toEqual([
      "SQL runs only through the tagged template helper",
    ]);
    expect(
      rules("orders/contract.ts", "const r = db.tx`select 1 from workspace where id = ${db.workspaceId}::uuid`;\n"),
    ).toEqual(["SQL lives in store/"]);
  });

  test("resolves zod aliases and requires a final strict mode", () => {
    const text =
      'import { z as schema } from "zod";\nconst A = schema.object({}).strict().passthrough();\nconst B = schema.object({});\nconst C = schema.looseObject({});\nconst D = schema.object({}).strict();\n';
    expect(rules("orders/contract.ts", text)).toEqual([
      "every zod object is .strict()",
      "every zod object is .strict()",
      "every zod object is .strict()",
    ]);
  });

  test("keeps module boundaries, with relative paths normalized", () => {
    expect(
      rules(
        "apps/web/server.ts",
        'import { x } from "@workdesk/orders/store/order";\nimport { execute } from "@workdesk/base/execute";\n',
      ),
    ).toEqual(["another module's store/ is private", "apps/web reaches modules only through @workdesk/wiring"]);
    expect(
      rules(
        "dispatch/ops/settle.ts",
        'import { a } from "@workdesk/billing/store/funds";\nimport { b } from "@workdesk/billing/routes";\nexport const settle = 1;\n',
      ),
    ).toEqual(["another module's store/ is private", ACROSS]);
    expect(
      rules(
        "dispatch/ops/settle.ts",
        'import { a } from "./../../billing/store/funds.ts";\nexport const settle = 1;\n',
      ),
    ).toEqual([ACROSS]);
    expect(
      rules(
        "dispatch/ops/settle.ts",
        'import { meter } from "@workdesk/billing/ops/meter";\nexport const settle = 1;\n',
      ),
    ).toEqual([]);
    expect(rules("orders/test/orders.test.ts", 'import { x } from "./../store/order.ts";\n')).toEqual([
      "a test imports no store/: it reads rows through world",
    ]);
    expect(rules("orders/ops/open.ts", "export const a = 1;\nexport const b = 2;\n")).toEqual([
      "an operation file has one export",
    ]);
  });

  test("lanes reach only lane helpers and their own contract", () => {
    const lane = "export function call(plan: P, signal: AbortSignal) {}";
    const onlyLane = "a lane imports only lane helpers and its own contract";
    for (const specifier of [
      "@workdesk/base/execute",
      "@workdesk/base/loop",
      "@workdesk/base/op",
      "@workdesk/base/pool",
      "@workdesk/base/testkit/world",
      "@workdesk/alerts/ops/notify",
      "../ops/notify.ts",
      "../store/activity.ts",
      "@workdesk/dispatch/contract",
      "../../base/pool.ts",
      "../../base/pool.js",
      "../lanes/../../base/pool",
      "@electric-sql/pglite",
      "pg",
      "postgres",
    ]) {
      expect(rules("alerts/lanes/notice.ts", `import "${specifier}";\n${lane}`)).toEqual([onlyLane]);
      expect(rules("alerts/lanes/notice.ts", `const pool = await import("${specifier}");\n${lane}`)).toEqual([
        onlyLane,
      ]);
    }
    expect(rules("alerts/lanes/notice.ts", `import pg = require("pg");\n${lane}`)).toEqual([onlyLane]);
    expect(rules("alerts/lanes/notice.ts", `const pg = require("pg");\n${lane}`)).toEqual([onlyLane]);
    for (const specifier of [
      "@workdesk/base/lane",
      "@workdesk/base/routes",
      "@workdesk/base/contract",
      "@workdesk/base/id",
      "@workdesk/base/refusals",
      "@workdesk/alerts/contract",
      "../contract.ts",
    ]) {
      expect(rules("alerts/lanes/notice.ts", `import "${specifier}";\n${lane}`)).toEqual([]);
    }
  });

  test("finds the same function written twice, as a declaration or an arrow", () => {
    const body =
      "{\n  const rows = await db.tx`select id from order_item where workspace_id = ${db.workspaceId}::uuid`;\n  return rows.length > 0 ? rows : null;\n}";
    const one = checkSource("orders/store/order.ts", `async function a(db: Db) ${body}\n`).functions;
    const two = checkSource("billing/store/funds.ts", `const b = async (db: Db) => ${body};\n`).functions;
    const three = checkSource("alerts/store/alert.ts", `const c = async function (db: Db) ${body};\n`).functions;
    expect(duplicates([...one, ...two, ...three]).map((f) => f.rule)).toEqual([
      "b is a (orders/store/order.ts) written twice",
      "c is a (orders/store/order.ts) written twice",
    ]);
  });
});
