export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue | undefined };

const FNV_OFFSET_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const encoder = new TextEncoder();

function rebuildCanonical(value: JsonValue): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : rebuildCanonical(item)));
  }
  const src = value as Record<string, JsonValue | undefined>;
  const keys = Object.keys(src).sort();
  const out: Record<string, JsonValue> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = src[k];
    if (v !== undefined) {
      out[k] = rebuildCanonical(v);
    }
  }
  return out;
}

export function canonicalJson(value: JsonValue): string {
  return JSON.stringify(rebuildCanonical(value));
}

export function canonicalHash(value: JsonValue): string {
  const json = canonicalJson(value);
  const bytes = encoder.encode(json);
  let h = FNV_OFFSET_64;
  for (let i = 0; i < bytes.length; i++) {
    h ^= BigInt(bytes[i]);
    h = (h * FNV_PRIME_64) & MASK_64;
  }
  return h.toString(16).padStart(16, "0");
}

export function canonicalHashBatch(values: readonly JsonValue[]): string[] {
  const out = new Array<string>(values.length);
  for (let i = 0; i < values.length; i++) {
    out[i] = canonicalHash(values[i]);
  }
  return out;
}
