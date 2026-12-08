export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue | undefined };

const HEX_CHARS = new Uint8Array([
  48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 97, 98, 99, 100, 101, 102,
]);
const INT_SCRATCH = new Uint8Array(24);

/**
 * Pure 32-bit integer (zero-float, zero-BigInt, zero-intermediate-string)
 * streaming 64-bit FNV-1a hasher.
 * FNV_PRIME_64 = 0x100000001b3 = 435 + 2^40.
 * Splitting xLo into two 16-bit halves keeps every intermediate product < 2^25
 * (exact V8 SMI/int32 with zero floating-point division!).
 */
class StreamingFnv1a64 {
  lo = 0x84222325;
  hi = 0xcbf29ce4;

  reset(): void {
    this.lo = 0x84222325;
    this.hi = 0xcbf29ce4;
  }

  writeByte(b: number): void {
    const xLo = this.lo ^ b;
    const p0 = (xLo & 0xffff) * 435;
    const p1 = ((xLo >>> 16) * 435) + (p0 >>> 16);
    this.lo = ((p1 << 16) | (p0 & 0xffff)) >>> 0;
    this.hi = (Math.imul(this.hi, 435) + (p1 >>> 16) + (xLo << 8)) >>> 0;
  }

  writeAscii(s: string): void {
    const len = s.length;
    let lo = this.lo;
    let hi = this.hi;
    for (let i = 0; i < len; i++) {
      const xLo = lo ^ s.charCodeAt(i);
      const p0 = (xLo & 0xffff) * 435;
      const p1 = ((xLo >>> 16) * 435) + (p0 >>> 16);
      lo = ((p1 << 16) | (p0 & 0xffff)) >>> 0;
      hi = (Math.imul(hi, 435) + (p1 >>> 16) + (xLo << 8)) >>> 0;
    }
    this.lo = lo;
    this.hi = hi;
  }

  writeJsonString(s: string): void {
    let lo = this.lo;
    let hi = this.hi;

    // Opening '"' (34)
    {
      const xLo = lo ^ 34;
      const p0 = (xLo & 0xffff) * 435;
      const p1 = ((xLo >>> 16) * 435) + (p0 >>> 16);
      lo = ((p1 << 16) | (p0 & 0xffff)) >>> 0;
      hi = (Math.imul(hi, 435) + (p1 >>> 16) + (xLo << 8)) >>> 0;
    }

    const len = s.length;
    for (let i = 0; i < len; i++) {
      const c = s.charCodeAt(i);
      if (c >= 32 && c < 128 && c !== 34 && c !== 92) {
        const xLo = lo ^ c;
        const p0 = (xLo & 0xffff) * 435;
        const p1 = ((xLo >>> 16) * 435) + (p0 >>> 16);
        lo = ((p1 << 16) | (p0 & 0xffff)) >>> 0;
        hi = (Math.imul(hi, 435) + (p1 >>> 16) + (xLo << 8)) >>> 0;
      } else {
        this.lo = lo;
        this.hi = hi;
        if (c === 34) {
          this.writeByte(92);
          this.writeByte(34);
        } else if (c === 92) {
          this.writeByte(92);
          this.writeByte(92);
        } else if (c === 8) {
          this.writeByte(92);
          this.writeByte(98);
        } else if (c === 12) {
          this.writeByte(92);
          this.writeByte(102);
        } else if (c === 10) {
          this.writeByte(92);
          this.writeByte(110);
        } else if (c === 13) {
          this.writeByte(92);
          this.writeByte(114);
        } else if (c === 9) {
          this.writeByte(92);
          this.writeByte(116);
        } else if (c < 32) {
          this.writeByte(92);
          this.writeByte(117);
          this.writeByte(48);
          this.writeByte(48);
          this.writeByte(HEX_CHARS[(c >>> 4) & 0xf]);
          this.writeByte(HEX_CHARS[c & 0xf]);
        } else if (c < 0x800) {
          this.writeByte(0xc0 | (c >>> 6));
          this.writeByte(0x80 | (c & 0x3f));
        } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
          const next = s.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            const cp = 0x10000 + (((c - 0xd800) << 10) | (next - 0xdc00));
            this.writeByte(0xf0 | (cp >>> 18));
            this.writeByte(0x80 | ((cp >>> 12) & 0x3f));
            this.writeByte(0x80 | ((cp >>> 6) & 0x3f));
            this.writeByte(0x80 | (cp & 0x3f));
            i++;
          } else {
            this.writeByte(92);
            this.writeByte(117);
            this.writeByte(HEX_CHARS[(c >>> 12) & 0xf]);
            this.writeByte(HEX_CHARS[(c >>> 8) & 0xf]);
            this.writeByte(HEX_CHARS[(c >>> 4) & 0xf]);
            this.writeByte(HEX_CHARS[c & 0xf]);
          }
        } else if (c >= 0xd800 && c <= 0xdfff) {
          this.writeByte(92);
          this.writeByte(117);
          this.writeByte(HEX_CHARS[(c >>> 12) & 0xf]);
          this.writeByte(HEX_CHARS[(c >>> 8) & 0xf]);
          this.writeByte(HEX_CHARS[(c >>> 4) & 0xf]);
          this.writeByte(HEX_CHARS[c & 0xf]);
        } else {
          this.writeByte(0xe0 | (c >>> 12));
          this.writeByte(0x80 | ((c >>> 6) & 0x3f));
          this.writeByte(0x80 | (c & 0x3f));
        }
        lo = this.lo;
        hi = this.hi;
      }
    }

    // Closing '"' (34)
    {
      const xLo = lo ^ 34;
      const p0 = (xLo & 0xffff) * 435;
      const p1 = ((xLo >>> 16) * 435) + (p0 >>> 16);
      lo = ((p1 << 16) | (p0 & 0xffff)) >>> 0;
      hi = (Math.imul(hi, 435) + (p1 >>> 16) + (xLo << 8)) >>> 0;
    }

    this.lo = lo;
    this.hi = hi;
  }

  writeInt32(n: number): void {
    let lo = this.lo;
    let hi = this.hi;
    if (n === 0) {
      const xLo = lo ^ 48;
      const p0 = (xLo & 0xffff) * 435;
      const p1 = ((xLo >>> 16) * 435) + (p0 >>> 16);
      this.lo = ((p1 << 16) | (p0 & 0xffff)) >>> 0;
      this.hi = (Math.imul(hi, 435) + (p1 >>> 16) + (xLo << 8)) >>> 0;
      return;
    }
    let val = n;
    if (val < 0) {
      const xLo = lo ^ 45;
      const p0 = (xLo & 0xffff) * 435;
      const p1 = ((xLo >>> 16) * 435) + (p0 >>> 16);
      lo = ((p1 << 16) | (p0 & 0xffff)) >>> 0;
      hi = (Math.imul(hi, 435) + (p1 >>> 16) + (xLo << 8)) >>> 0;
      val = -val;
    }
    const buf = INT_SCRATCH;
    let count = 0;
    while (val > 0) {
      const q = (val / 10) | 0;
      buf[count++] = 48 + (val - q * 10);
      val = q;
    }
    for (let i = count - 1; i >= 0; i--) {
      const xLo = lo ^ buf[i];
      const p0 = (xLo & 0xffff) * 435;
      const p1 = ((xLo >>> 16) * 435) + (p0 >>> 16);
      lo = ((p1 << 16) | (p0 & 0xffff)) >>> 0;
      hi = (Math.imul(hi, 435) + (p1 >>> 16) + (xLo << 8)) >>> 0;
    }
    this.lo = lo;
    this.hi = hi;
  }

  hex(): string {
    return (
      this.hi.toString(16).padStart(8, "0") +
      this.lo.toString(16).padStart(8, "0")
    );
  }
}

const SHARED_HASHER = new StreamingFnv1a64();

function sortKeysInPlace(keys: string[], len: number): void {
  if (len <= 1) return;
  if (len <= 16) {
    for (let i = 1; i < len; i++) {
      const k = keys[i];
      let j = i - 1;
      while (j >= 0 && keys[j] > k) {
        keys[j + 1] = keys[j];
        j--;
      }
      keys[j + 1] = k;
    }
  } else {
    keys.sort();
  }
}

// `Array.isArray` does not narrow readonly arrays out of a union; this guard does.
function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function hashValue(value: JsonValue, hasher: StreamingFnv1a64): void {
  if (value === null) {
    hasher.writeAscii("null");
    return;
  }
  if (typeof value === "string") {
    hasher.writeJsonString(value);
    return;
  }
  if (typeof value === "number") {
    const num = value;
    if (!Number.isFinite(num)) {
      hasher.writeAscii("null");
    } else if ((num | 0) === num && num > -2147483648) {
      hasher.writeInt32(num);
    } else {
      hasher.writeAscii(Object.is(num, -0) ? "0" : String(num));
    }
    return;
  }
  if (typeof value === "boolean") {
    hasher.writeAscii(value ? "true" : "false");
    return;
  }
  if (isJsonArray(value)) {
    hasher.writeByte(91); // '['
    const len = value.length;
    for (let i = 0; i < len; i++) {
      if (i > 0) hasher.writeByte(44); // ','
      const item = value[i];
      if (item === undefined) {
        hasher.writeAscii("null");
      } else {
        hashValue(item, hasher);
      }
    }
    hasher.writeByte(93); // ']'
    return;
  }

  const obj = value;
  const keys = Object.keys(obj);
  const kLen = keys.length;
  sortKeysInPlace(keys, kLen);

  hasher.writeByte(123); // '{'
  let wrote = false;
  for (let i = 0; i < kLen; i++) {
    const k = keys[i];
    const v = obj[k];
    if (v === undefined) continue;
    if (wrote) hasher.writeByte(44); // ','
    wrote = true;
    hasher.writeJsonString(k);
    hasher.writeByte(58); // ':'
    hashValue(v, hasher);
  }
  hasher.writeByte(125); // '}'
}

function writeCanonicalJson(value: JsonValue): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    const num = value;
    if (!Number.isFinite(num)) return "null";
    return Object.is(num, -0) ? "0" : String(num);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (isJsonArray(value)) {
    let out = "[";
    for (let i = 0; i < value.length; i++) {
      if (i > 0) out += ",";
      const item = value[i];
      out += item === undefined ? "null" : writeCanonicalJson(item);
    }
    return out + "]";
  }
  const obj = value;
  const keys = Object.keys(obj);
  sortKeysInPlace(keys, keys.length);
  let out = "{";
  let wrote = false;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = obj[k];
    if (v === undefined) continue;
    if (wrote) out += ",";
    wrote = true;
    out += JSON.stringify(k) + ":" + writeCanonicalJson(v);
  }
  return out + "}";
}

export function canonicalJson(value: JsonValue): string {
  return writeCanonicalJson(value);
}

export function canonicalHash(value: JsonValue): string {
  SHARED_HASHER.reset();
  hashValue(value, SHARED_HASHER);
  return SHARED_HASHER.hex();
}

export function canonicalHashBatch(values: readonly JsonValue[]): string[] {
  const n = values.length;
  const out = new Array<string>(n);
  const hasher = SHARED_HASHER;
  for (let i = 0; i < n; i++) {
    hasher.reset();
    hashValue(values[i], hasher);
    out[i] = hasher.hex();
  }
  return out;
}
