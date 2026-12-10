export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export const MAGIC: readonly [number, number] = [0x44, 0x57] as const;
export const HEADER_LEN = 7;
export const TRAILER_LEN = 4;
export const ALLOWED_FLAGS_MASK = 0x03;

export interface DecodedFrame {
  readonly flags: number;
  readonly payload: Uint8Array;
}

export type FrameError =
  | { readonly kind: "InvalidConfig" }
  | { readonly kind: "InvalidMagic" }
  | { readonly kind: "InvalidFlags"; readonly flags: number }
  | { readonly kind: "FrameTooLarge"; readonly length: number; readonly maxSize: number }
  | { readonly kind: "ChecksumMismatch"; readonly expected: number; readonly actual: number }
  | { readonly kind: "UnexpectedEof"; readonly buffered: number }
  | { readonly kind: "DecoderPoisoned" };

export interface FrameDecoder {
  bufferedBytes(): number;
  isPoisoned(): boolean;
  reset(): void;
  push(chunk: Uint8Array): Result<DecodedFrame[], FrameError>;
  finish(): Result<null, FrameError>;
}

export function crc32(data: Uint8Array): number {
  void data;
  throw new Error("not implemented");
}

export function encodeFrame(
  payload: Uint8Array,
  flags: number,
  maxFrameSize: number,
): Result<Uint8Array, FrameError> {
  void payload;
  void flags;
  void maxFrameSize;
  throw new Error("not implemented");
}

export function createFrameDecoder(maxFrameSize: number): Result<FrameDecoder, FrameError> {
  void maxFrameSize;
  throw new Error("not implemented");
}
