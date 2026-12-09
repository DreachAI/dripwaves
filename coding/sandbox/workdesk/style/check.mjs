import { posix } from "node:path";
import ts from "@typescript/typescript6";

const NETWORK = ["http", "https", "http2", "net", "tls", "dgram", "undici", "axios", "got", "ws"];
const NETWORK_HOMES = [/^base\/lane\.ts$/, /^[a-z]+\/lanes\/[a-z]+\.ts$/];
const NETWORK_GLOBALS = ["globalThis", "window", "self"];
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
const LANE_BASE = /^@workdesk\/base\/(?:lane|routes|contract|id|refusals)$/;
const NET_RULE = "the network is reached only from lanes/";
const ACROSS = "a module reaches another only by @workdesk/<module>/contract or ops";

const lineOf = (source, index) => source.slice(0, index).split("\n").length;
const homed = (path, homes) => homes.some((home) => home.test(path));
const moduleOf = (path) => path.split("/")[0];
const literalText = (node) => {
  const expression = node && ts.skipOuterExpressions(node);
  return expression && ts.isStringLiteralLike(expression) ? expression.text : null;
};

export function checkSource(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true);
  const networkHome = homed(path, NETWORK_HOMES);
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
    if (!networkHome) find(node, NET_RULE);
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
    if (
      ts.isExternalModuleReference(node) ||
      (ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require")))
    ) {
      const name = literalText(ts.isExternalModuleReference(node) ? node.expression : node.arguments[0]);
      if (name !== null) imports.push({ node, name });
      else find(node, "an import names its module as a literal");
    }
    if (ts.isIdentifier(node)) {
      if (node.text === "fetch" && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node))
        networkCall(node);
      if (!networkHome && NETWORK_GLOBALS.includes(node.text)) find(node, NET_RULE);
    }
    if (
      (ts.isPropertyAccessExpression(node) && node.name.text === "fetch") ||
      (ts.isElementAccessExpression(node) && literalText(node.argumentExpression) === "fetch")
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
    const resolved = name.startsWith(".") ? posix.normalize(posix.join(posix.dirname(path), name)) : name;
    if (
      !networkHome &&
      (NETWORK.includes(name.replace(/^node:/, "")) || /^(?:@workdesk\/)?base\/lane(?:\.[jt]s)?$/.test(resolved))
    )
      find(node, NET_RULE);
    for (const rule of boundary(path, name, resolved)) find(node, rule);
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

function boundary(path, name, resolved) {
  const module = moduleOf(path);
  if (/\/lanes\//.test(path)) {
    const ownContract = resolved === `@workdesk/${module}/contract` || resolved === `${module}/contract.ts`;
    return LANE_BASE.test(name) || ownContract ? [] : ["a lane imports only lane helpers and its own contract"];
  }
  if (/\/test\//.test(path) && resolved.includes("/store/"))
    return ["a test imports no store/: it reads rows through world"];
  const target = resolved.match(/^@workdesk\/([a-z]+)\/(.+)$/) ?? resolved.match(/^([a-z]+)\/(.+)\.ts$/);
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
