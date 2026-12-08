import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const {
  encodeU64,
  decodeU64,
  zigzagEncodeI64,
  zigzagDecodeI64,
  encodeI64,
  decodeI64,
  encodeManyU64,
  decodeAllU64,
} = await import(target);

function must(res) {
  if (!res.ok) assert.fail(`expected ok, got error ${String(res.error)}`);
  return res.value;
}

test("encodes and decodes 1-byte boundaries 0 and 127", () => {
  assert.deepEqual([...must(encodeU64(0n))], [0x00]);
  assert.deepEqual([...must(encodeU64(127n))], [0x7f]);
  assert.deepEqual(must(decodeU64(Uint8Array.from([0x00]))), { value: 0n, bytesRead: 1 });
  assert.deepEqual(must(decodeU64(Uint8Array.from([0x7f]))), { value: 127n, bytesRead: 1 });
});

test("encodes and decodes multi-byte canonical LEB128 values", () => {
  assert.deepEqual([...must(encodeU64(128n))], [0x80, 0x01]);
  assert.deepEqual([...must(encodeU64(300n))], [0xac, 0x02]);
  assert.deepEqual([...must(encodeU64(16384n))], [0x80, 0x80, 0x01]);
  assert.deepEqual(must(decodeU64(Uint8Array.from([0xac, 0x02]))), { value: 300n, bytesRead: 2 });
});

test("handles exact u64::MAX (10 bytes) and rejects u64 overflow", () => {
  const max = 18446744073709551615n;
  const enc = must(encodeU64(max));
  assert.deepEqual([...enc], [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01]);
  assert.deepEqual(must(decodeU64(enc)), { value: max, bytesRead: 10 });
  assert.deepEqual(encodeU64(-1n), { ok: false, error: "Overflow" });
  assert.deepEqual(encodeU64(max + 1n), { ok: false, error: "Overflow" });
});

test("rejects 10th byte > 0x01 as Overflow", () => {
  const bad1 = Uint8Array.from([0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02]);
  const bad2 = Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x81, 0x00]);
  assert.deepEqual(decodeU64(bad1), { ok: false, error: "Overflow" });
  assert.deepEqual(decodeU64(bad2), { ok: false, error: "Overflow" });
});

test("rejects non-canonical trailing zero bytes", () => {
  assert.deepEqual(decodeU64(Uint8Array.from([0x80, 0x00])), { ok: false, error: "NonCanonical" });
  assert.deepEqual(decodeU64(Uint8Array.from([0x81, 0x80, 0x00])), { ok: false, error: "NonCanonical" });
  const nonCanon10 = Uint8Array.from([0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00]);
  assert.deepEqual(decodeU64(nonCanon10), { ok: false, error: "NonCanonical" });
});

test("rejects empty buffer and truncated continuation sequences", () => {
  assert.deepEqual(decodeU64(new Uint8Array(0)), { ok: false, error: "Truncated" });
  assert.deepEqual(decodeU64(Uint8Array.from([0x80])), { ok: false, error: "Truncated" });
  assert.deepEqual(decodeU64(Uint8Array.from([0xff, 0xff, 0xff])), { ok: false, error: "Truncated" });
});

test("handles offset parameter and OutOfBounds offsets", () => {
  const buf = Uint8Array.from([0x01, 0xac, 0x02, 0x7f]);
  assert.deepEqual(must(decodeU64(buf, 1)), { value: 300n, bytesRead: 2 });
  assert.deepEqual(must(decodeU64(buf, 3)), { value: 127n, bytesRead: 1 });
  assert.deepEqual(decodeU64(buf, 4), { ok: false, error: "Truncated" });
  assert.deepEqual(decodeU64(buf, 5), { ok: false, error: "OutOfBounds" });
  assert.deepEqual(decodeU64(buf, -1), { ok: false, error: "OutOfBounds" });
});

test("ZigZag mapping matches exact protobuf/Rust bit pattern", () => {
  const pairs = [
    [0n, 0n],
    [-1n, 1n],
    [1n, 2n],
    [-2n, 3n],
    [2n, 4n],
    [2147483647n, 4294967294n],
    [-2147483648n, 4294967295n],
    [9223372036854775807n, 18446744073709551614n],
    [-9223372036854775808n, 18446744073709551615n],
  ];
  for (const [signed, unsigned] of pairs) {
    assert.equal(must(zigzagEncodeI64(signed)), unsigned);
    assert.equal(must(zigzagDecodeI64(unsigned)), signed);
  }
});

test("ZigZag rejects out-of-range i64 and u64 values", () => {
  assert.deepEqual(zigzagEncodeI64(9223372036854775808n), { ok: false, error: "Overflow" });
  assert.deepEqual(zigzagEncodeI64(-9223372036854775809n), { ok: false, error: "Overflow" });
  assert.deepEqual(zigzagDecodeI64(-1n), { ok: false, error: "Overflow" });
  assert.deepEqual(zigzagDecodeI64(18446744073709551616n), { ok: false, error: "Overflow" });
});

test("encodeI64 and decodeI64 round-trip small negative values in 1 byte", () => {
  const encNeg1 = must(encodeI64(-1n));
  assert.deepEqual([...encNeg1], [0x01]);
  assert.deepEqual(must(decodeI64(encNeg1)), { value: -1n, bytesRead: 1 });

  const encNeg64 = must(encodeI64(-64n));
  assert.deepEqual([...encNeg64], [0x7f]);
  assert.deepEqual(must(decodeI64(encNeg64)), { value: -64n, bytesRead: 1 });
});

test("encodeI64 and decodeI64 round-trip i64::MIN and i64::MAX", () => {
  const min = -9223372036854775808n;
  const max = 9223372036854775807n;
  const encMin = must(encodeI64(min));
  const encMax = must(encodeI64(max));
  assert.equal(encMin.length, 10);
  assert.equal(encMax.length, 10);
  assert.deepEqual(must(decodeI64(encMin)), { value: min, bytesRead: 10 });
  assert.deepEqual(must(decodeI64(encMax)), { value: max, bytesRead: 10 });
});

test("encodeManyU64 and decodeAllU64 handle streams and empty lists", () => {
  assert.deepEqual([...must(encodeManyU64([]))], []);
  assert.deepEqual(must(decodeAllU64(new Uint8Array(0))), []);

  const vals = [0n, 1n, 127n, 128n, 16383n, 16384n, 1n << 32n, 18446744073709551615n];
  const encoded = must(encodeManyU64(vals));
  assert.deepEqual(must(decodeAllU64(encoded)), vals);
});

test("decodeAllU64 fails on trailing truncated or non-canonical varint", () => {
  const truncated = Uint8Array.from([0x05, 0x80]);
  assert.deepEqual(decodeAllU64(truncated), { ok: false, error: "Truncated" });
  const nonCanon = Uint8Array.from([0x05, 0x80, 0x00]);
  assert.deepEqual(decodeAllU64(nonCanon), { ok: false, error: "NonCanonical" });
});

test("bit-boundary powers of two encode to exact expected byte counts", () => {
  for (let bits = 0; bits < 64; bits += 1) {
    const val = 1n << BigInt(bits);
    const enc = must(encodeU64(val));
    const expectedLen = Math.floor(bits / 7) + 1;
    assert.equal(enc.length, expectedLen, `failed length for 2^${bits}`);
    assert.deepEqual(must(decodeU64(enc)), { value: val, bytesRead: expectedLen });
  }
});

test("ignores trailing bytes after a complete varint in decodeU64", () => {
  const buf = Uint8Array.from([0x80, 0x01, 0xff, 0xff, 0xff]);
  assert.deepEqual(must(decodeU64(buf, 0)), { value: 128n, bytesRead: 2 });
});
