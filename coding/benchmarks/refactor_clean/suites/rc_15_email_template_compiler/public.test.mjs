import test from "node:test";
import assert from "node:assert/strict";
import { compileTemplate, escapeHtml, renderTemplate, TemplateError } from "./src/index.ts";

test("escapes HTML entities in standard interpolation and strips comments", () => {
  const tpl = "Hello {{ user.name }}{{! internal note }}! Link: {{ url }}";
  const out = renderTemplate(tpl, {
    user: { name: '<script>alert("x")</script>' },
    url: "https://a.test?x=1&y='2'",
  });
  assert.equal(
    out,
    "Hello &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;! Link: https://a.test?x=1&amp;y=&#39;2&#39;",
  );
  assert.equal(escapeHtml(`<&>"'`), "&lt;&amp;&gt;&quot;&#39;");
});

test("supports nested #if/#else and #each with loop metadata", () => {
  const tpl = compileTemplate(
    "{{#if show}}<ul>{{#each items}}<li>{{@index}}:{{name}}{{#if @last}}!{{/if}}</li>{{else}}empty{{/each}}</ul>{{else}}hidden{{/if}}",
  );
  assert.equal(
    tpl.render({ show: true, items: [{ name: "A" }, { name: "B" }] }),
    "<ul><li>0:A</li><li>1:B!</li></ul>",
  );
  assert.equal(tpl.render({ show: true, items: [] }), "<ul>empty</ul>");
  assert.equal(tpl.render({ show: false, items: [{ name: "A" }] }), "hidden");
});

test("blocks raw triple braces by default and allows when opted in", () => {
  assert.throws(
    () => compileTemplate("{{{ body }}}"),
    (err) => err instanceof TemplateError && err.code === "RAW_NOT_ALLOWED",
  );
  assert.equal(renderTemplate("{{{ body }}}", { body: "<b>ok</b>" }, { allowRaw: true }), "<b>ok</b>");
});
