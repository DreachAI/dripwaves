import test from "node:test";
import assert from "node:assert/strict";

const target = process.env.R2TS_TARGET ?? "./gold.ts";
const { crc32, encodeFrame, createFrameDecoder } = await import(target);

const te = new TextEncoder();

function must(res) {
  assert.equal(res.ok, true, `expected ok, got ${JSON.stringify(res)}`);
  return res.value;
}

function concatBytes(...chunks) {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

test("crc32 matches standard IEEE 802.3 test vector '123456789' -> 0xCBF43926", () => {
  assert.equal(crc32(te.encode("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0x00000000);
});

test("encodes and decodes single frame in one chunk with exact payload and flags", () => {
  const payload = te.encode("hello wire world");
  const wire = must(encodeFrame(payload, 0x03, 1024));
  assert.equal(wire.length, 7 + payload.length + 4);
  const dec = must(createFrameDecoder(1024));
  const frames = must(dec.push(wire));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].flags, 0x03);
  assert.deepEqual(frames[0].payload, payload);
  assert.equal(dec.bufferedBytes(), 0);
  assert.deepEqual(dec.finish(), { ok: true, value: null });
});

test("decodes empty 0-byte payload frame cleanly", () => {
  const wire = must(encodeFrame(new Uint8Array(0), 0x00, 0));
  assert.equal(wire.length, 11);
  const dec = must(createFrameDecoder(0));
  const frames = must(dec.push(wire));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].payload.length, 0);
  assert.deepEqual(dec.finish(), { ok: true, value: null });
});

test("handles 1-byte-at-a-time chunk splits across magic, flags, length, payload, and CRC", () => {
  const f1 = must(encodeFrame(te.encode("alpha"), 0x01, 256));
  const f2 = must(encodeFrame(te.encode("beta-gamma"), 0x02, 256));
  const stream = concatBytes(f1, f2);
  const dec = must(createFrameDecoder(256));
  const collected = [];
  for (let i = 0; i < stream.length; i += 1) {
    const out = must(dec.push(stream.subarray(i, i + 1)));
    collected.push(...out);
  }
  assert.equal(collected.length, 2);
  assert.deepEqual(collected[0], { flags: 0x01, payload: te.encode("alpha") });
  assert.deepEqual(collected[1], { flags: 0x02, payload: te.encode("beta-gamma") });
  assert.deepEqual(dec.finish(), { ok: true, value: null });
});

test("decodes multiple back-to-back frames delivered in a single chunk", () => {
  const framesIn = [0, 1, 2, 3, 4].map((i) => must(encodeFrame(te.encode(`msg-${i}`), i & 3, 64)));
  const dec = must(createFrameDecoder(64));
  const out = must(dec.push(concatBytes(...framesIn)));
  assert.equal(out.length, 5);
  for (let i = 0; i < 5; i += 1) {
    assert.equal(out[i].flags, i & 3);
    assert.deepEqual(out[i].payload, te.encode(`msg-${i}`));
  }
});

test("handles arbitrary mid-frame chunk splits leaving partial next frame buffered", () => {
  const f1 = must(encodeFrame(te.encode("first"), 0, 100));
  const f2 = must(encodeFrame(te.encode("second"), 1, 100));
  const combined = concatBytes(f1, f2);
  const splitPoint = f1.length + 5; // 5 bytes into f2 header
  const dec = must(createFrameDecoder(100));

  const out1 = must(dec.push(combined.subarray(0, splitPoint)));
  assert.equal(out1.length, 1);
  assert.deepEqual(out1[0].payload, te.encode("first"));
  assert.equal(dec.bufferedBytes(), 5);

  const out2 = must(dec.push(combined.subarray(splitPoint)));
  assert.equal(out2.length, 1);
  assert.deepEqual(out2[0].payload, te.encode("second"));
  assert.equal(dec.bufferedBytes(), 0);
});

test("rejects bad magic immediately upon receiving 2 bytes and poisons decoder", () => {
  const dec = must(createFrameDecoder(1024));
  assert.deepEqual(dec.push(Uint8Array.from([0x44])), { ok: true, value: [] });
  assert.deepEqual(dec.push(Uint8Array.from([0x00])), { ok: false, error: { kind: "InvalidMagic" } });
  assert.equal(dec.isPoisoned(), true);
  assert.deepEqual(dec.push(new Uint8Array(0)), { ok: false, error: { kind: "DecoderPoisoned" } });
});

test("rejects reserved flag bits immediately upon receiving 3 bytes", () => {
  const dec = must(createFrameDecoder(1024));
  assert.deepEqual(dec.push(Uint8Array.from([0x44, 0x57, 0x04])), {
    ok: false,
    error: { kind: "InvalidFlags", flags: 0x04 },
  });
  assert.deepEqual(encodeFrame(new Uint8Array(1), 0x80, 100), {
    ok: false,
    error: { kind: "InvalidFlags", flags: 0x80 },
  });
});

test("rejects oversized frame immediately on 7-byte header (DoS cap before payload arrives)", () => {
  const dec = must(createFrameDecoder(16));
  // Header claiming 100,000 bytes payload, with ZERO payload bytes sent!
  const header = Uint8Array.from([0x44, 0x57, 0x00, 0x00, 0x01, 0x86, 0xa0]);
  assert.deepEqual(dec.push(header), {
    ok: false,
    error: { kind: "FrameTooLarge", length: 100000, maxSize: 16 },
  });
  assert.equal(dec.isPoisoned(), true);
});

test("encodeFrame rejects payload exceeding maxFrameSize", () => {
  assert.deepEqual(encodeFrame(new Uint8Array(17), 0, 16), {
    ok: false,
    error: { kind: "FrameTooLarge", length: 17, maxSize: 16 },
  });
});

test("detects single-bit payload corruption and reports exact expected vs actual CRC32", () => {
  const wire = must(encodeFrame(te.encode("integrity-check"), 0x01, 128));
  const corrupted = wire.slice();
  corrupted[9] ^= 0x01; // flip 1 bit in payload
  const expectedCrc = crc32(corrupted.subarray(0, corrupted.length - 4));
  const actualCrc = crc32(wire.subarray(0, wire.length - 4));

  const dec = must(createFrameDecoder(128));
  assert.deepEqual(dec.push(corrupted), {
    ok: false,
    error: { kind: "ChecksumMismatch", expected: expectedCrc, actual: actualCrc },
  });
});

test("detects header flag bit flip via CRC32 coverage of header", () => {
  const wire = must(encodeFrame(te.encode("header-protected"), 0x00, 128));
  const tampered = wire.slice();
  tampered[2] = 0x01; // still valid flag bit, but CRC must fail!
  const dec = must(createFrameDecoder(128));
  const res = dec.push(tampered);
  assert.equal(res.ok, false);
  assert.equal(res.error.kind, "ChecksumMismatch");
});

test("finish detects truncated trailing frame bytes as UnexpectedEof", () => {
  const wire = must(encodeFrame(te.encode("truncated"), 0, 128));
  const dec = must(createFrameDecoder(128));
  assert.deepEqual(dec.push(wire.subarray(0, wire.length - 2)), { ok: true, value: [] });
  assert.deepEqual(dec.finish(), {
    ok: false,
    error: { kind: "UnexpectedEof", buffered: wire.length - 2 },
  });
  assert.equal(dec.isPoisoned(), true);
});

test("reset clears poison and residual buffer allowing clean stream recovery", () => {
  const dec = must(createFrameDecoder(64));
  assert.equal(dec.push(Uint8Array.from([0x00, 0x00])).ok, false);
  assert.equal(dec.isPoisoned(), true);
  dec.reset();
  assert.equal(dec.isPoisoned(), false);
  assert.equal(dec.bufferedBytes(), 0);

  const wire = must(encodeFrame(te.encode("recovered"), 0x02, 64));
  const frames = must(dec.push(wire));
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].payload, te.encode("recovered"));
});

test("rejects invalid negative or >u32 maxFrameSize configuration", () => {
  assert.deepEqual(createFrameDecoder(-1), { ok: false, error: { kind: "InvalidConfig" } });
  assert.deepEqual(createFrameDecoder(0x1_0000_0000), { ok: false, error: { kind: "InvalidConfig" } });
  assert.deepEqual(encodeFrame(new Uint8Array(0), 0, -5), { ok: false, error: { kind: "InvalidConfig" } });
});

test("decoded payload Uint8Array is isolated from subsequent mutations to input chunk", () => {
  const wire = must(encodeFrame(te.encode("immutable"), 0, 128));
  const dec = must(createFrameDecoder(128));
  const frames = must(dec.push(wire));
  wire.fill(0xff);
  assert.deepEqual(frames[0].payload, te.encode("immutable"));
});
