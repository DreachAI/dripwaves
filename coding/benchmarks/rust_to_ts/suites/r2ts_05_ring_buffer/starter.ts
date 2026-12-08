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

export function createRingBuffer<T>(
  capacity: number,
  policy: OverflowPolicy,
): Result<RingBuffer<T>, RingError> {
  void capacity;
  void policy;
  throw new Error("not implemented");
}
