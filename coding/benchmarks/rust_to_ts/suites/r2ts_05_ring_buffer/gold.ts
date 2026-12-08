export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type Option<T> =
  | { readonly some: true; readonly value: T }
  | { readonly some: false };

export type OverflowPolicy = "Reject" | "Overwrite";

export type RingError = "ZeroCapacity" | "BufferFull";

export type PushOutcome<T> =
  | { readonly kind: "Pushed" }
  | { readonly kind: "Overwritten"; readonly evicted: T };

export interface RingBuffer<T> {
  capacity(): number;
  len(): number;
  isEmpty(): boolean;
  isFull(): boolean;
  push(item: T): Result<PushOutcome<T>, RingError>;
  pop(): Option<T>;
  peek(): Option<T>;
  peekBack(): Option<T>;
  get(index: number): Option<T>;
  drain(maxCount?: number): T[];
  toArray(): T[];
  clear(): void;
}

type Slot<T> = { readonly some: true; readonly value: T } | { readonly some: false };

const NONE: { readonly some: false } = { some: false };

export function createRingBuffer<T>(
  capacity: number,
  policy: OverflowPolicy,
): Result<RingBuffer<T>, RingError> {
  if (!Number.isInteger(capacity) || capacity <= 0) {
    return { ok: false, error: "ZeroCapacity" };
  }

  const buf: Slot<T>[] = Array.from({ length: capacity }, () => NONE);
  let head = 0;
  let length = 0;

  function pop(): Option<T> {
    if (length === 0) return NONE;
    const slot = buf[head];
    buf[head] = NONE;
    head = (head + 1) % capacity;
    length -= 1;
    return slot !== undefined && slot.some ? { some: true, value: slot.value } : NONE;
  }

  function get(index: number): Option<T> {
    if (!Number.isInteger(index) || index < 0 || index >= length) {
      return NONE;
    }
    const slot = buf[(head + index) % capacity];
    return slot !== undefined && slot.some ? { some: true, value: slot.value } : NONE;
  }

  return {
    ok: true,
    value: {
      capacity(): number {
        return capacity;
      },
      len(): number {
        return length;
      },
      isEmpty(): boolean {
        return length === 0;
      },
      isFull(): boolean {
        return length === capacity;
      },
      push(item: T): Result<PushOutcome<T>, RingError> {
        if (length === capacity) {
          if (policy === "Reject") {
            return { ok: false, error: "BufferFull" };
          }
          const oldSlot = buf[head];
          buf[head] = { some: true, value: item };
          head = (head + 1) % capacity;
          if (oldSlot !== undefined && oldSlot.some) {
            return { ok: true, value: { kind: "Overwritten", evicted: oldSlot.value } };
          }
          return { ok: true, value: { kind: "Pushed" } };
        }
        const tail = (head + length) % capacity;
        buf[tail] = { some: true, value: item };
        length += 1;
        return { ok: true, value: { kind: "Pushed" } };
      },
      pop,
      peek(): Option<T> {
        return get(0);
      },
      peekBack(): Option<T> {
        if (length === 0) return NONE;
        return get(length - 1);
      },
      get,
      drain(maxCount?: number): T[] {
        const limit =
          maxCount === undefined
            ? length
            : Math.max(0, Math.min(Math.floor(maxCount), length));
        const out: T[] = [];
        for (let i = 0; i < limit; i += 1) {
          const item = pop();
          if (item.some) {
            out.push(item.value);
          }
        }
        return out;
      },
      toArray(): T[] {
        const out: T[] = [];
        for (let i = 0; i < length; i += 1) {
          const item = get(i);
          if (item.some) {
            out.push(item.value);
          }
        }
        return out;
      },
      clear(): void {
        while (length > 0) {
          pop();
        }
        head = 0;
      },
    },
  };
}
