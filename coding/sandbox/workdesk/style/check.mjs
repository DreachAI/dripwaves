import { posix } from "node:path";
import ts from "@typescript/typescript6";

const NETWORK = [
  "node:http",
  "node:https",
  "node:http2",
  "node:net",
  "node:tls",
  "node:dgram",
  "undici",
  "axios",
  "got",
  "ws",
  "@workdesk/base/lane",
];
const NETWORK_HOMES = [/^base\/lane\.ts$/, /^[a-z]+\/lanes\/[a-z]+\.ts$/];
const NETWORK_GLOBALS = ["globalThis", "window", "self"];
const DATABASE_IMPORT =
  /^(?:(?:@workdesk\/)?base\/(?:op|pool)(?:\.ts)?$|(?:@electric-sql\/pglite|pg|pg-pool|postgres)(?:\/|$))/;
const SQL_HOMES = [
  /^[a-z]+\/store\/[a-z]+\.ts$/,
  /^base\/(execute|loop|pool)\.ts$/,
  /^base\/testkit\/[a-z]+\.ts$/,
  /^[a-z/]+\/test\/[a-z]+\.test\.ts$/,
];
const TENANT_HOMES = [/^[a-z]+\/store\/[a-z]+\.ts$/, /^base\/execute\.ts$/];
const SQL_VERBS = /^\s*(select|insert|update|delete|with)\b/i;
const SQL_RUNNERS = ["exec", "query", "unsafe", "execProtocol", "execProtocolRaw"];
const BINDING = /^\s*select set_config\(/;
const TENANT = /\$\{[\w.]*workspaceId\}/;
const TENANT_PREDICATE = /\b(?:\w+\.)?workspace_id\s*=\s*\$\{[\w.]*workspaceId\}/;
const WORKSPACE_PREDICATE = /\b(?:\w+\.)?id\s*=\s*\$\{[\w.]*workspaceId\}/;
const WHERE = /\bwhere\b([\s\S]*?)(?=\bwhere\b|\border by\b|\blimit\b|\bfor update\b|\bgroup by\b|$)/gi;
const STORE_TAG = "db.tx";
const OWNERS = { order_item: ["orders"], dispatch_job: ["dispatch"], activity: ["alerts"], receipt: ["billing"] };
const TABLE_USE = /\b(?:from|into|update|join)\s+(\w+)/gi;
const ZOD_MODES = ["strict", "strip", "passthrough", "loose", "catchall"];
const DUPLICATE_MIN = 120;
const WEB_BASE = ["contract", "id", "op", "refusals"];
const NET_RULE = "the network is reached only from lanes/";
const ACROSS = "a module reaches another only by @workdesk/<module>/contract or ops";

const lineOf = (source, index) => source.slice(0, index).split("\n").length;
const homed = (path, homes) => homes.some((home) => home.test(path));
const moduleOf = (path) => path.split("/")[0];

export function checkSource(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true);
  const findings = [];
  const find = (node, rule) => findings.push({ path, line: lineOf(text, node.getStart(source)), rule });
  const imports = [];
  const zod = new Set();
  let exports = 0;
  const comments = new Set();
  const noteComments = (ranges) => {
    for (const range of ranges ?? []) {
      if (comments.has(range.pos)) continue;
      comments.add(range.pos);
      findings.push({ path, line: lineOf(text, range.pos), rule: "no comments: the why lives in README.md or Linear" });
    }
  };
  const walk = (node) => {
    for (const child of node.getChildren(source)) {
      if (child.getChildCount(source) === 0) {
        noteComments(ts.getLeadingCommentRanges(text, child.getFullStart()));
        noteComments(ts.getTrailingCommentRanges(text, child.getEnd()));
      } else walk(child);
    }
  };
  walk(source);

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== "zod") continue;
    const clause = statement.importClause;
    if (clause?.name) zod.add(clause.name.text);
    if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) zod.add(clause.namedBindings.name.text);
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) {
        if ((element.propertyName ?? element.name).text === "z") zod.add(element.name.text);
      }
    }
  }

  const networkCall = (node) => {
    if (!homed(path, NETWORK_HOMES)) find(node, NET_RULE);
    const call = node.parent;
    if (!ts.isCallExpression(call) || call.expression !== node) {
      find(node, "fetch is called directly, never aliased");
      return;
    }
    const init = call.arguments[1];
    const signalled =
      init && ts.isObjectLiteralExpression(init) && init.properties.some((p) => p.name?.getText(source) === "signal");
    if (!signalled) find(call, "every fetch passes { signal }");
  };

  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) find(node, "no any");
    if (ts.isNonNullExpression(node)) find(node, "no non-null assertion");
    if (ts.isTypeAssertionExpression(node)) find(node, "no type assertion");
    if (
      ts.isAsExpression(node) &&
      !(ts.isTypeReferenceNode(node.type) && node.type.typeName.getText(source) === "const")
    ) {
      find(node, "no type assertion other than as const");
    }
    if (ts.isEnumDeclaration(node)) find(node, "no enum");
    if (ts.isModuleDeclaration(node)) find(node, "no namespace");
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) find(node, "no class");
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) find(node, "no barrel re-export");
    if (
      ts.isVariableStatement(node) &&
      node.parent === source &&
      (node.declarationList.flags & ts.NodeFlags.Let) !== 0
    ) {
      find(node, "no file-top let");
    }
    if (
      node.parent === source &&
      ts.canHaveModifiers(node) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      exports += 1;
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.push({ node, name: node.moduleSpecifier.text });
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const named = node.arguments[0];
      if (named && ts.isStringLiteral(named)) imports.push({ node, name: named.text });
      else find(node, "an import names its module as a literal");
    }
    if (
      ts.isIdentifier(node) &&
      node.text === "fetch" &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    ) {
      networkCall(node);
    }
    if (
      ((ts.isPropertyAccessExpression(node) && node.name.text === "fetch") ||
        (ts.isElementAccessExpression(node) &&
          ts.isStringLiteralLike(node.argumentExpression) &&
          node.argumentExpression.text === "fetch")) &&
      NETWORK_GLOBALS.includes(node.expression.getText(source))
    ) {
      networkCall(node);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "eval") {
      find(node, "no eval or new Function");
    }
    if (ts.isNewExpression(node) && node.expression.getText(source) === "Function")
      find(node, "no eval or new Function");
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      SQL_RUNNERS.includes(node.expression.name.text) &&
      path !== "base/pool.ts"
    ) {
      find(node, "SQL runs only through the tagged template helper");
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && zod.has(node.expression.text)) {
      if (node.name.text === "looseObject") find(node, "every zod object is .strict()");
      if (node.name.text === "object" && !strictChain(node.parent)) find(node, "every zod object is .strict()");
    }
    if (ts.isTaggedTemplateExpression(node)) {
      const sql = node.template.getText(source).slice(1, -1);
      if (SQL_VERBS.test(sql)) {
        if (!homed(path, SQL_HOMES)) find(node, "SQL lives in store/");
        if (/\boffset\b/i.test(sql)) find(node, "pages are keyset, never offset");
        if (/--|\/\*/.test(sql)) find(node, "no comments inside SQL");
        if (homed(path, TENANT_HOMES) && !BINDING.test(sql) && !tenantBound(sql)) {
          find(node, "every store query filters on workspace_id = ${db.workspaceId}");
        }
        if (/^[a-z]+\/store\//.test(path)) {
          if (node.tag.getText(source) !== STORE_TAG) find(node, `store/ runs SQL only through ${STORE_TAG}`);
          for (const table of tablesOf(sql)) {
            const owners = OWNERS[table];
            if (owners && !owners.includes(moduleOf(path)))
              find(node, `${table} belongs to ${owners.join("/")}: ask it`);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  for (const { node, name } of imports) {
    if (NETWORK.includes(name) && !homed(path, NETWORK_HOMES)) find(node, NET_RULE);
    for (const rule of boundary(path, name)) find(node, rule);
  }
  if (/^[a-z]+\/ops\/[a-z]+\.ts$/.test(path) && exports !== 1) {
    findings.push({ path, line: 1, rule: "an operation file has one export" });
  }
  if (/\/lanes\/[a-z]+\.ts$/.test(path)) {
    const call = source.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "call");
    const signal = call?.parameters[1];
    if (!signal || signal.type?.getText(source) !== "AbortSignal") {
      findings.push({ path, line: 1, rule: "a lane exports call(plan, signal: AbortSignal)" });
    }
  }
  return { findings, functions: functionsOf(source, path, text) };
}

function strictChain(call) {
  const modes = [];
  let node = call;
  while (node.parent && (ts.isPropertyAccessExpression(node.parent) || ts.isCallExpression(node.parent))) {
    node = node.parent;
    if (ts.isPropertyAccessExpression(node) && ZOD_MODES.includes(node.name.text)) modes.push(node.name.text);
  }
  return modes.length > 0 && modes.every((mode) => mode === "strict");
}

function tenantBound(sql) {
  const body = sql.replace(/\breturning\b[\s\S]*$/i, "");
  const wheres = [...body.matchAll(WHERE)];
  if (wheres.length > 0) return wheres.some((m) => tenantWhere(m[1], tablesOf(body.slice(0, m.index)).at(-1)));
  return /^\s*insert\b/i.test(body) && TENANT.test(body);
}

function tenantWhere(where, table) {
  if (TENANT_PREDICATE.test(where)) return true;
  return table === "workspace" && WORKSPACE_PREDICATE.test(where);
}

function tablesOf(sql) {
  return [...sql.matchAll(TABLE_USE)].map((m) => m[1]);
}

function boundary(path, name) {
  const module = moduleOf(path);
  const resolved = name.startsWith(".") ? posix.normalize(posix.join(posix.dirname(path), name)) : name;
  const target = resolved.match(/^@workdesk\/([a-z]+)\/(.+)$/) ?? resolved.match(/^([a-z]+)\/(.+)\.ts$/);
  if (/\/test\//.test(path) && resolved.includes("/store/"))
    return ["a test imports no store/: it reads rows through world"];
  if (/\/lanes\//.test(path) && (resolved.includes("/store/") || DATABASE_IMPORT.test(resolved))) {
    return ["a lane has no database: it takes a plan and answers"];
  }
  if (!target) return resolved.startsWith("../") || resolved.startsWith("apps/") ? [ACROSS] : [];
  const [, other, file] = target;
  if (name.startsWith(".")) return other === module ? [] : [ACROSS];
  if (other !== "base" && file.startsWith("store/")) return ["another module's store/ is private"];
  if (path.startsWith("apps/web/")) {
    const allowed = other === "wiring" || (other === "base" && (WEB_BASE.includes(file) || /\/test\//.test(path)));
    return allowed ? [] : ["apps/web reaches modules only through @workdesk/wiring"];
  }
  if (other === "base" || other === module || module === "wiring") return [];
  return file === "contract" || file.startsWith("ops/") ? [] : [ACROSS];
}

function functionsOf(source, path, text) {
  const functions = [];
  const note = (name, bodyNode, at) => {
    const body = bodyNode.getText(source).replaceAll(/\s+/g, " ");
    if (body.length >= DUPLICATE_MIN) functions.push({ name, body, path, line: lineOf(text, at.getStart(source)) });
  };
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.body && statement.name) {
      note(statement.name.text, statement.body, statement);
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const init = declaration.initializer;
      if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && ts.isIdentifier(declaration.name)) {
        note(declaration.name.text, init.body, declaration);
      }
    }
  }
  return functions;
}

export function duplicates(functions) {
  const written = new Map();
  const findings = [];
  for (const fn of functions) {
    const first = written.get(fn.body);
    if (first) {
      findings.push({
        path: fn.path,
        line: fn.line,
        rule: `${fn.name} is ${first.name} (${first.path}) written twice`,
      });
    } else written.set(fn.body, fn);
  }
  return findings;
}
