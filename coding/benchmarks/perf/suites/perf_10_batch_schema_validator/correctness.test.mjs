import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { compileValidator, validateBatch } = mod;

assert.equal(typeof compileValidator, "function");
assert.equal(typeof validateBatch, "function");

const schema = {
  type: "object",
  required: ["id", "status", "actor", "items"],
  additionalProperties: false,
  properties: {
    id: { type: "string", pattern: "^ord_[0-9]+$", minLength: 5, maxLength: 20 },
    status: { type: "string", enum: ["open", "paid", "void"] },
    priority: { type: "number", integer: true, min: 1, max: 5 },
    active: { type: "boolean" },
    note: { type: "null" },
    actor: {
      type: "object",
      required: ["email"],
      additionalProperties: false,
      properties: {
        email: { type: "string", minLength: 3 },
      },
    },
    items: {
      type: "array",
      minItems: 1,
      maxItems: 3,
      items: {
        type: "object",
        required: ["sku", "qty"],
        additionalProperties: false,
        properties: {
          sku: { type: "string", minLength: 2 },
          qty: { type: "number", integer: true, min: 1, max: 100 },
        },
      },
    },
  },
};

const validate = compileValidator(schema);

// 1. Valid payload
assert.deepEqual(
  validate({
    id: "ord_123",
    status: "open",
    priority: 3,
    active: true,
    note: null,
    actor: { email: "a@b.io" },
    items: [{ sku: "AB", qty: 2 }],
  }),
  { valid: true, errors: [] }
);

// 2. Multiple errors across nested object, array, additionalProperties, NaN, enum, pattern
const bad = validate({
  id: "bad",
  status: "unknown",
  priority: 2.5,
  active: "yes",
  note: "not-null",
  actor: { email: "x", extra: 1 },
  items: [{ sku: "A", qty: 0 }],
  rogue: true,
});
assert.equal(bad.valid, false);
assert.deepEqual(bad.errors, [
  { path: "id", code: "minLength" },
  { path: "id", code: "pattern" },
  { path: "status", code: "enum" },
  { path: "priority", code: "integer" },
  { path: "active", code: "type" },
  { path: "note", code: "type" },
  { path: "actor.email", code: "minLength" },
  { path: "actor.extra", code: "additionalProperty" },
  { path: "items[0].sku", code: "minLength" },
  { path: "items[0].qty", code: "min" },
  { path: "rogue", code: "additionalProperty" },
]);

// 3. Missing required & non-finite number
const bad2 = validate({ id: "ord_1", status: "paid", priority: Number.NaN, items: [] });
assert.equal(bad2.valid, false);
assert.deepEqual(bad2.errors, [
  { path: "actor", code: "required" },
  { path: "priority", code: "type" },
  { path: "items", code: "minItems" },
]);

// 4. Batch summary
const summary = validateBatch(schema, [
  { id: "ord_1", status: "open", actor: { email: "a@b.io" }, items: [{ sku: "S1", qty: 1 }] },
  { id: "bad", status: "open", actor: { email: "a@b.io" }, items: [{ sku: "S1", qty: 1 }] },
]);
assert.equal(summary.validCount, 1);
assert.equal(summary.invalidCount, 1);
assert.equal(summary.totalErrors, 2);

console.log(`PASS perf_10_batch_schema_validator (${path.basename(target)})`);
