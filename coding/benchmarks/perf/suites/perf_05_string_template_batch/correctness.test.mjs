import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { compileTemplate, renderBatch } = mod;

assert.equal(typeof compileTemplate, "function");
assert.equal(typeof renderBatch, "function");

// 1. Plain literal
assert.equal(compileTemplate("hello world")({}), "hello world");

// 2. HTML escaping vs raw triple-brace
const t1 = compileTemplate("<p>{{name}}</p><div>{{{rawHtml}}}</div>");
assert.equal(
  t1({ name: `Alice & <Bob> "O'Neil"`, rawHtml: "<b>ok</b>" }),
  `<p>Alice &amp; &lt;Bob&gt; &quot;O&#39;Neil&quot;</p><div><b>ok</b></div>`
);

// 3. Nested paths, primitives, null/undefined fallback, object value -> ""
const t2 = compileTemplate(
  "Hi {{ user.profile.name | Guest <1> }}! Raw={{{ user.badge | <i>none</i> }}} Age={{user.age}} Active={{user.active}} Obj={{user.profile}} Deep={{a.b.c.d|miss}}"
);
assert.equal(
  t2({
    user: { profile: { name: "Ada" }, age: 36, active: true, badge: null },
    a: { b: { c: { d: "hit" } } },
  }),
  "Hi Ada! Raw= <i>none</i>  Age=36 Active=true Obj= Deep=hit"
);
assert.equal(
  t2({ user: { profile: { name: undefined } } }),
  "Hi  Guest &lt;1&gt; ! Raw= <i>none</i>  Age= Active= Obj= Deep=miss"
);

// 4. renderBatch across multiple templates
const templates = ["Hello {{name}}!", "[{{code|0}}] {{{msg}}}"];
const rendered = renderBatch(templates, [
  { templateIndex: 0, context: { name: "A&B" } },
  { templateIndex: 1, context: { code: 200, msg: "<em>ok</em>" } },
  { templateIndex: 1, context: { msg: "missing" } },
]);
assert.deepEqual(rendered, ["Hello A&amp;B!", "[200] <em>ok</em>", "[0] missing"]);

console.log(`PASS perf_05_string_template_batch (${path.basename(target)})`);
