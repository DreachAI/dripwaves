import test from "node:test";
import assert from "node:assert/strict";
import { compileTemplate, renderTemplate, TemplateError } from "./src/index.ts";

test("blocks prototype pollution paths and ignores inherited prototype properties", () => {
  for (const bad of ["{{__proto__}}", "{{user.constructor}}", "{{a.prototype.b}}"]) {
    assert.throws(
      () => renderTemplate(bad, { user: {}, a: {} }),
      (err) => err instanceof TemplateError && err.code === "FORBIDDEN_PATH",
    );
  }
  assert.equal(renderTemplate("[{{toString}}][{{valueOf}}]", {}), "[][]");
  assert.throws(
    () => renderTemplate("{{toString}}", {}, { strictVariables: true }),
    (err) => err instanceof TemplateError && err.code === "MISSING_VAR",
  );
});

test("handles parent scope fallback, explicit ../ traversal, and primitive #each items via this", () => {
  const tpl = "{{#each groups}}[{{title}}:{{#each items}}{{this}}({{../../org}},{{../title}},{{@first}}/{{@last}}){{/each}}]{{/each}}";
  const out = renderTemplate(tpl, {
    org: "Acme",
    groups: [
      { title: "G1", items: ["x", "y"] },
      { title: "G2", items: [] },
    ],
  });
  assert.equal(out, "[G1:x(Acme,G1,true/false)y(Acme,G1,false/true)][G2:]");
});

test("evaluates truthiness edge cases: 0, NaN, empty array, empty string falsy; '0' and {} truthy", () => {
  const tpl = compileTemplate("{{#if v}}T{{else}}F{{/if}}");
  for (const falsy of [false, null, undefined, "", 0, Number.NaN, []]) {
    assert.equal(tpl.render({ v: falsy }), "F");
  }
  for (const truthy of [true, "0", "false", {}, [0], -1]) {
    assert.equal(tpl.render({ v: truthy }), "T");
  }
});

test("reports exact 1-based line and column numbers for compile errors", () => {
  assert.throws(
    () => compileTemplate("line1\n  {{#if ok}}hi{{/each}}"),
    (err) => err instanceof TemplateError && err.code === "MISMATCHED_CLOSE" && err.line === 2 && err.column === 15,
  );
  assert.throws(
    () => compileTemplate("a\nb\n{{unclosed"),
    (err) => err instanceof TemplateError && err.code === "UNCLOSED_TAG" && err.line === 3 && err.column === 1,
  );
  assert.throws(
    () => compileTemplate("{{#if x}}1{{else}}2{{else}}3{{/if}}"),
    (err) => err instanceof TemplateError && err.code === "DUPLICATE_ELSE" && err.line === 1 && err.column === 20,
  );
  assert.throws(
    () => compileTemplate("{{#each list}}\n  {{this}}"),
    (err) => err instanceof TemplateError && err.code === "UNCLOSED_BLOCK" && err.line === 1 && err.column === 1,
  );
  assert.throws(
    () => compileTemplate("{{   }}"),
    (err) => err instanceof TemplateError && err.code === "EMPTY_EXPRESSION",
  );
  assert.throws(
    () => compileTemplate("{{else}}"),
    (err) => err instanceof TemplateError && err.code === "UNEXPECTED_TAG",
  );
});

test("compiled template is reusable and stateless across distinct renders", () => {
  const tpl = compileTemplate("{{ws}}:{{#each nums}}{{this}}{{/each}}");
  assert.equal(tpl.render({ ws: "w1", nums: [1, 2] }), "w1:12");
  assert.equal(tpl.render({ ws: "w2", nums: [3] }), "w2:3");
});
