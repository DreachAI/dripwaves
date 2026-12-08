import test from "node:test";
import assert from "node:assert/strict";
import { compileFilter } from "./src/index.ts";

test("escaped punctuation and literal Unicode are not syntax or normalized", () => {
  const match = compileFilter("t", String.raw`NOT NOT title~"🦀 \"OR\"\\\t\n" AND tag="é"` );
  assert.equal(match({tenant: "t", title: `X 🦀 "OR"\\\t\n`, tags: ["e\u0301"]}), false);
  assert.equal(match({tenant: "t", title: `X 🦀 "OR"\\\t\n`, tags: ["é"]}), true);
  assert.equal(match({tenant: "foreign", get title() { assert.fail("evaluated cross-tenant row"); }}), false);
});
test("reports lexer and parser error offsets in UTF-16 code units", () => {
  const cases = [
    [String.raw`tag="🦀\q"`, "ESCAPE:7"],
    ['tag="🦀', "QUOTE:4"],
    ['(tag="x"', "PAREN:8"],
    ['status~"x"', "OP:6"],
    ['tag="" tag=""', "TRAILING:7"],
    ['constructor="x"', "FIELD:0"],
  ];
  for (const [input, message] of cases) {
    assert.throws(() => compileFilter("t", input), {name: "SyntaxError", message});
  }
});
