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

const U32_MAX = 0xffffffff;

function isU32(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && n <= U32_MAX;
}

function isU8(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && n <= 0xff;
}

function readU32Be(buf: Uint8Array, pos: number): number {
  const b0 = buf[pos] ?? 0;
  const b1 = buf[pos + 1] ?? 0;
  const b2 = buf[pos + 2] ?? 0;
  const b3 = buf[pos + 3] ?? 0;
  return (((b0 << 24) >>> 0) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
}

function writeU32Be(buf: Uint8Array, pos: number, value: number): void {
  buf[pos] = (value >>> 24) & 0xff;
  buf[pos + 1] = (value >>> 16) & 0xff;
  buf[pos + 2] = (value >>> 8) & 0xff;
  buf[pos + 3] = value & 0xff;
}

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    const byte = data[i] ?? 0;
    crc = (crc ^ byte) >>> 0;
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 1) !== 0) {
        crc = ((crc >>> 1) ^ 0xedb88320) >>> 0;
      } else {
        crc = crc >>> 1;
      }
    }
  }
  return (~crc) >>> 0;
}

export function encodeFrame(
  payload: Uint8Array,
  flags: number,
  maxFrameSize: number,
): Result<Uint8Array, FrameError> {
  if (!isU32(maxFrameSize)) {
    return { ok: false, error: { kind: "InvalidConfig" } };
  }
  if (!isU8(flags) || (flags & ~ALLOWED_FLAGS_MASK) !== 0) {
    return { ok: false, error: { kind: "InvalidFlags", flags } };
  }
  if (payload.length > maxFrameSize) {
    return {
      ok: false,
      error: { kind: "FrameTooLarge", length: payload.length, maxSize: maxFrameSize },
    };
  }
  const frame = new Uint8Array(HEADER_LEN + payload.length + TRAILER_LEN);
  frame[0] = MAGIC[0];
  frame[1] = MAGIC[1];
  frame[2] = flags;
  writeU32Be(frame, 3, payload.length);
  frame.set(payload, HEADER_LEN);
  const checksum = crc32(frame.subarray(0, HEADER_LEN + payload.length));
  writeU32Be(frame, HEADER_LEN + payload.length, checksum);
  return { ok: true, value: frame };
}

export function createFrameDecoder(maxFrameSize: number): Result<FrameDecoder, FrameError> {
  if (!isU32(maxFrameSize)) {
    return { ok: false, error: { kind: "InvalidConfig" } };
  }

  let buf = new Uint8Array(0);
  let offset = 0;
  let poisoned = false;

  function append(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    const avail = buf.length - offset;
    const next = new Uint8Array(avail + chunk.length);
    if (avail > 0) {
      next.set(buf.subarray(offset), 0);
    }
    next.set(chunk, avail);
    buf = next;
    offset = 0;
  }

  function compact(): void {
    if (offset === 0) return;
    if (offset >= buf.length) {
      buf = new Uint8Array(0);
      offset = 0;
    } else if (offset >= 4096 || offset * 2 >= buf.length) {
      buf = buf.slice(offset);
      offset = 0;
    }
  }

  return {
    ok: true,
    value: {
      bufferedBytes(): number {
        return buf.length - offset;
      },
      isPoisoned(): boolean {
        return poisoned;
      },
      reset(): void {
        buf = new Uint8Array(0);
        offset = 0;
        poisoned = false;
      },
      push(chunk: Uint8Array): Result<DecodedFrame[], FrameError> {
        if (poisoned) {
          return { ok: false, error: { kind: "DecoderPoisoned" } };
        }
        append(chunk);
        const frames: DecodedFrame[] = [];

        for (;;) {
          const avail = buf.length - offset;
          if (avail < 2) break;
          if (buf[offset] !== MAGIC[0] || buf[offset + 1] !== MAGIC[1]) {
            poisoned = true;
            return { ok: false, error: { kind: "InvalidMagic" } };
          }
          if (avail < 3) break;
          const flags = buf[offset + 2] ?? 0;
          if ((flags & ~ALLOWED_FLAGS_MASK) !== 0) {
            poisoned = true;
            return { ok: false, error: { kind: "InvalidFlags", flags } };
          }
          if (avail < HEADER_LEN) break;
          const length = readU32Be(buf, offset + 3);
          if (length > maxFrameSize) {
            poisoned = true;
            return {
              ok: false,
              error: { kind: "FrameTooLarge", length, maxSize: maxFrameSize },
            };
          }
          const totalLen = HEADER_LEN + length + TRAILER_LEN;
          if (avail < totalLen) break;

          const bodyEnd = offset + HEADER_LEN + length;
          const expected = crc32(buf.subarray(offset, bodyEnd));
          const actual = readU32Be(buf, bodyEnd);
          if (expected !== actual) {
            poisoned = true;
            return {
              ok: false,
              error: { kind: "ChecksumMismatch", expected, actual },
            };
          }
          const payload = buf.slice(offset + HEADER_LEN, bodyEnd);
          frames.push({ flags, payload });
          offset += totalLen;
        }

        compact();
        return { ok: true, value: frames };
      },
      finish(): Result<null, FrameError> {
        if (poisoned) {
          return { ok: false, error: { kind: "DecoderPoisoned" } };
        }
        const rem = buf.length - offset;
        if (rem > 0) {
          poisoned = true;
          return { ok: false, error: { kind: "UnexpectedEof", buffered: rem } };
        }
        return { ok: true, value: null };
      },
    },
  };
}
