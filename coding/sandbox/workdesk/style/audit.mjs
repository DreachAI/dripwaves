import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { checkSource, duplicates } from "./check.mjs";
import MODULES from "./modules.json" with { type: "json" };

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const FROZEN = { "base/schema/core.sql": "297da51d1e2bd363ee1283407c006344a99e39402a6068a8373fcce5ec888463" };
const TABLES = ["workspace", "account", "order_item", "dispatch_job", "activity", "receipt"];

const ROOT_FILES = [
  ".gitignore",
  ".oxfmtrc.json",
  ".oxlintrc.json",
  "AGENTS.md",
  "README.md",
  "STYLE.md",
  "knip.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "tsconfig.json",
  "vitest.config.ts",
];
const PACKAGE_FILES = ["README.md", "package.json", "tsconfig.json"];
const MODULE_FILES = {
  base: ["contract.ts", "execute.ts", "id.ts", "lane.ts", "loop.ts", "op.ts", "pool.ts", "refusals.ts", "routes.ts"],
  billing: ["contract.ts", "routes.ts", "prices.json"],
  wiring: ["door.ts", "modules.ts", "worker.ts"],
};
const MODULE_DIRS = { base: ["schema", "test", "testkit"] };
const DEFAULT_DIRS = ["ops", "store", "lanes", "test"];
const LEAF = { ops: /^[a-z]+\.ts$/, store: /^[a-z]+\.ts$/, lanes: /^[a-z]+\.ts$/, testkit: /^[a-z]+\.ts$/ };
const TEST = /^[a-z]+\.test\.ts$/;
const TREE_RULE = "the tree is frozen: say why on the issue before adding a file or folder";

function allowed(parts, dir) {
  const [top, second, third] = parts;
  if (parts.length === 1)
    return dir ? MODULES.includes(top) || ["apps", "style"].includes(top) : ROOT_FILES.includes(top);
  if (MODULES.includes(top)) {
    if (parts.length === 2) {
      if (dir) return (MODULE_DIRS[top] ?? DEFAULT_DIRS).includes(second);
      return [...PACKAGE_FILES, ...(MODULE_FILES[top] ?? ["contract.ts", "routes.ts"])].includes(second);
    }
    if (parts.length === 3 && !dir) {
      if (second === "test") return TEST.test(third);
      if (second === "schema") return third === "core.sql";
      return LEAF[second]?.test(third) ?? false;
    }
    return false;
  }
  if (top === "apps") {
    if (parts.length === 2) return dir && second === "web";
    if (parts.length === 3) return dir ? third === "test" : [...PACKAGE_FILES, "server.ts", "view.ts"].includes(third);
    return parts.length === 4 && !dir && third === "test" && TEST.test(parts[3]);
  }
  if (top === "style") {
    if (parts.length === 2)
      return dir ? second === "test" : [...PACKAGE_FILES, "audit.mjs", "check.mjs", "modules.json"].includes(second);
    return parts.length === 3 && !dir && second === "test" && TEST.test(third);
  }
  return false;
}

export function audit(root = ROOT) {
  const findings = [];
  const find = (path, rule, line = 1) => findings.push({ path, line, rule });
  const sources = [];
  const walk = (parts) => {
    for (const entry of readdirSync(join(root, ...parts), { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const path = [...parts, entry.name];
      const dir = entry.isDirectory();
      if (!allowed(path, dir)) {
        find(path.join("/"), TREE_RULE);
        continue;
      }
      if (dir) walk(path);
      else if (entry.name.endsWith(".ts")) sources.push(path.join("/"));
    }
  };
  walk([]);

  const declared = declaredModules(root);
  if (declared === null || declared.join() !== MODULES.join()) {
    find("wiring/modules.ts", `MODULES must declare exactly ${JSON.stringify(MODULES)} as style/modules.json does`);
  }

  for (const [file, pinned] of Object.entries(FROZEN)) {
    const path = join(root, file);
    if (!existsSync(path)) {
      find(file, "the schema file is missing");
      continue;
    }
    const text = readFileSync(path, "utf8");
    const digest = createHash("sha256").update(text).digest("hex");
    if (digest !== pinned)
      find(file, `the schema is pinned: repin ${digest.slice(0, 12)}… in style/audit.mjs with the migration`);
    for (const [, table] of text.matchAll(/create table (\w+)/g)) {
      if (!TABLES.includes(table)) find(file, `table ${table} is not one of the six`);
    }
  }

  const functions = [];
  for (const path of sources.sort((a, b) => a.localeCompare(b))) {
    const checked = checkSource(path, readFileSync(join(root, path), "utf8"));
    findings.push(...checked.findings);
    functions.push(...checked.functions);
  }
  findings.push(...duplicates(functions));
  return findings;
}

function declaredModules(root) {
  const path = join(root, "wiring/modules.ts");
  if (!existsSync(path)) return null;
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ESNext, true);
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!ts.isIdentifier(name) || name.text !== "MODULES" || !initializer) continue;
      const literal = ts.isAsExpression(initializer) ? initializer.expression : initializer;
      if (!ts.isArrayLiteralExpression(literal)) return null;
      const names = literal.elements.map((element) => (ts.isStringLiteral(element) ? element.text : null));
      return names.includes(null) ? null : names;
    }
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const findings = audit();
  for (const { path, line, rule } of findings) console.log(`audit ${path}:${line} ${rule}`);
  console.log(findings.length === 0 ? "audit: clean" : `${findings.length} findings`);
  process.exitCode = findings.length === 0 ? 0 : 1;
}
