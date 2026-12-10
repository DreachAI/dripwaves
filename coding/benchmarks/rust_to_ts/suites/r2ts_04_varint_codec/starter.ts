export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type VarintError = "Truncated" | "Overflow" | "NonCanonical" | "OutOfBounds";

export interface DecodeResult {
  readonly value: bigint;
  readonly bytesRead: number;
}

export function encodeU64(value: bigint): Result<Uint8Array, VarintError> {
  void value;
  throw new Error("not implemented");
}

export function decodeU64(bytes: Uint8Array, offset?: number): Result<DecodeResult, VarintError> {
  void bytes;
  void offset;
  throw new Error("not implemented");
}

export function zigzagEncodeI64(value: bigint): Result<bigint, VarintError> {
  void value;
  throw new Error("not implemented");
}

export function zigzagDecodeI64(encoded: bigint): Result<bigint, VarintError> {
  void encoded;
  throw new Error("not implemented");
}

export function encodeI64(value: bigint): Result<Uint8Array, VarintError> {
  void value;
  throw new Error("not implemented");
}

export function decodeI64(bytes: Uint8Array, offset?: number): Result<DecodeResult, VarintError> {
  void bytes;
  void offset;
  throw new Error("not implemented");
}

export function encodeManyU64(values: readonly bigint[]): Result<Uint8Array, VarintError> {
  void values;
  throw new Error("not implemented");
}

export function decodeAllU64(bytes: Uint8Array): Result<bigint[], VarintError> {
  void bytes;
  throw new Error("not implemented");
}
