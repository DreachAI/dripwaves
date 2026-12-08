import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { parseCsv } = mod;

assert.equal(typeof parseCsv, "function");

// 1. Empty
assert.deepEqual(parseCsv(""), []);

// 2. Basic LF & trailing newline
assert.deepEqual(parseCsv("a,b,c\n1,2,3\n"), [
  ["a", "b", "c"],
  ["1", "2", "3"],
]);

// 3. No trailing newline
assert.deepEqual(parseCsv("a,b,c\n1,2,3"), [
  ["a", "b", "c"],
  ["1", "2", "3"],
]);

// 4. CRLF + quoted commas + escaped quotes + embedded newlines
const tricky =
  'id,name,bio,amount\r\n' +
  '1,"Doe, Jane","Says ""hello""\r\nworld",42.50\r\n' +
  '2,"","""""",\r\n' +
  '3,plain,"line1\nline2",0';
assert.deepEqual(parseCsv(tricky), [
  ["id", "name", "bio", "amount"],
  ["1", "Doe, Jane", 'Says "hello"\nworld', "42.50"],
  ["2", "", '""', ""],
  ["3", "plain", "line1\nline2", "0"],
]);

// 5. Trailing comma at EOF
assert.deepEqual(parseCsv("a,b,"), [["a", "b", ""]]);

// 6. Empty middle line
assert.deepEqual(parseCsv("a,b\n\nc,d\n"), [["a", "b"], [""], ["c", "d"]]);

// 7. Single quoted empty field on a line
assert.deepEqual(parseCsv('""\n'), [[""]]);

console.log(`PASS perf_03_csv_fast_parse (${path.basename(target)})`);
