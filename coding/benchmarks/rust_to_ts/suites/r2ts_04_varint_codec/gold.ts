export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type VarintError = "Truncated" | "Overflow" | "NonCanonical" | "OutOfBounds";

export interface DecodeResult {
  readonly value: bigint;
  readonly bytesRead: number;
}

const U64_MAX = 18446744073709551615n;
const U64_MASK = 0xffffffffffffffffn;
const I64_MIN = -9223372036854775808n;
const I64_MAX = 9223372036854775807n;

export function encodeU64(value: bigint): Result<Uint8Array, VarintError> {
  if (value < 0n || value > U64_MAX) {
    return { ok: false, error: "Overflow" };
  }
  const buf: number[] = [];
  let v = value;
  for (;;) {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) {
      byte |= 0x80;
    }
    buf.push(byte);
    if (v === 0n) break;
  }
  return { ok: true, value: Uint8Array.from(buf) };
}

export function decodeU64(bytes: Uint8Array, offset = 0): Result<DecodeResult, VarintError> {
  if (!Number.isInteger(offset) || offset < 0 || offset > bytes.length) {
    return { ok: false, error: "OutOfBounds" };
  }
  if (offset === bytes.length) {
    return { ok: false, error: "Truncated" };
  }
  let result = 0n;
  let shift = 0n;
  for (let idx = 0; offset + idx < bytes.length; idx += 1) {
    const byte = bytes[offset + idx];
    if (byte === undefined) {
      return { ok: false, error: "Truncated" };
    }
    const payload = BigInt(byte & 0x7f);
    if (idx === 9) {
      if (byte > 0x01) {
        return { ok: false, error: "Overflow" };
      }
      if (byte === 0x00) {
        return { ok: false, error: "NonCanonical" };
      }
      result |= payload << 63n;
      return { ok: true, value: { value: result, bytesRead: 10 } };
    }
    result |= payload << shift;
    if ((byte & 0x80) === 0) {
      if (idx > 0 && byte === 0x00) {
        return { ok: false, error: "NonCanonical" };
      }
      return { ok: true, value: { value: result, bytesRead: idx + 1 } };
    }
    shift += 7n;
  }
  return { ok: false, error: "Truncated" };
}

export function zigzagEncodeI64(value: bigint): Result<bigint, VarintError> {
  if (value < I64_MIN || value > I64_MAX) {
    return { ok: false, error: "Overflow" };
  }
  const encoded = ((value << 1n) ^ (value >> 63n)) & U64_MASK;
  return { ok: true, value: encoded };
}

export function zigzagDecodeI64(encoded: bigint): Result<bigint, VarintError> {
  if (encoded < 0n || encoded > U64_MAX) {
    return { ok: false, error: "Overflow" };
  }
  const half = encoded >> 1n;
  const decoded = (encoded & 1n) === 1n ? -half - 1n : half;
  return { ok: true, value: decoded };
}

export function encodeI64(value: bigint): Result<Uint8Array, VarintError> {
  const zz = zigzagEncodeI64(value);
  if (!zz.ok) return zz;
  return encodeU64(zz.value);
}

export function decodeI64(bytes: Uint8Array, offset = 0): Result<DecodeResult, VarintError> {
  const dec = decodeU64(bytes, offset);
  if (!dec.ok) return dec;
  const signed = zigzagDecodeI64(dec.value.value);
  if (!signed.ok) return signed;
  return { ok: true, value: { value: signed.value, bytesRead: dec.value.bytesRead } };
}

export function encodeManyU64(values: readonly bigint[]): Result<Uint8Array, VarintError> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (const v of values) {
    const enc = encodeU64(v);
    if (!enc.ok) return enc;
    chunks.push(enc.value);
    total += enc.value.length;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return { ok: true, value: out };
}

export function decodeAllU64(bytes: Uint8Array): Result<bigint[], VarintError> {
  const out: bigint[] = [];
  let pos = 0;
  while (pos < bytes.length) {
    const res = decodeU64(bytes, pos);
    if (!res.ok) return res;
    out.push(res.value.value);
    pos += res.value.bytesRead;
  }
  return { ok: true, value: out };
}
