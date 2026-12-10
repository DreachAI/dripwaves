import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { SseParser, parseSseStream } = mod;

assert.equal(typeof SseParser, "function");
assert.equal(typeof parseSseStream, "function");

const enc = new TextEncoder();

// 1. BOM + comments + multi-line data + event + id + retry + CRLF + invalid retry + UTF-8
const payload =
  "\uFEFF" +
  ": keep-alive comment\r\n" +
  "event: delta\r\n" +
  "id: evt-1\r\n" +
  "retry: 1500\r\n" +
  "data: line 1\r\n" +
  "data:  leading-space-kept\r\n" +
  "data:héllo 🚀\r\n" +
  "\r\n" +
  "event: empty_no_data\n" +
  "\n" +
  "id: evt-2\n" +
  "retry: nope\n" +
  "data: plain\n" +
  "\n" +
  "data: trailing-without-final-blank";

const fullBytes = enc.encode(payload);

// Split into tiny 7-byte chunks to stress every possible boundary (BOM, CRLF, UTF-8, colon)
const chunks = [];
for (let i = 0; i < fullBytes.length; i += 7) {
  chunks.push(fullBytes.subarray(i, Math.min(fullBytes.length, i + 7)));
}

const expected = [
  {
    event: "delta",
    data: "line 1\n leading-space-kept\nhéllo 🚀",
    id: "evt-1",
    retry: 1500,
  },
  {
    event: "message",
    data: "plain",
    id: "evt-2",
    retry: null,
  },
  {
    event: "message",
    data: "trailing-without-final-blank",
    id: null,
    retry: null,
  },
];

assert.deepEqual(parseSseStream([fullBytes]), expected);
assert.deepEqual(parseSseStream(chunks), expected);

// 2. Split right between \r and \n
const crlfChunks = [enc.encode("data: first\r"), enc.encode("\n\r"), enc.encode("\ndata: second\n\n")];
assert.deepEqual(parseSseStream(crlfChunks), [
  { event: "message", data: "first", id: null, retry: null },
  { event: "message", data: "second", id: null, retry: null },
]);

console.log(`PASS perf_08_streaming_sse_parser (${path.basename(target)})`);
