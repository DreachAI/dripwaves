export interface Position {
  readonly recordedAt: number;
  readonly id: string;
}

export type ActivityKind = "opened" | "commented" | "closed";

export interface Activity extends Position {
  readonly actor: string;
  readonly kind: ActivityKind;
  readonly summary: string;
}

export interface FeedQuery {
  readonly cursor?: string;
  readonly limit: number;
  readonly kind?: ActivityKind;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

// The cursor is an opaque presentation token, not an authorization boundary.
export function encodePosition({ recordedAt, id }: Position): string {
  return `${recordedAt}:${encodeURIComponent(id)}`;
}

export function decodePosition(cursor: string): Position {
  const match = /^(\d+):(.+)$/.exec(cursor);
  if (!match?.[1] || !match[2]) {
    throw new RangeError("malformed feed cursor");
  }
  const recordedAt = Number(match[1]);
  validateTimestamp(recordedAt);
  return { recordedAt, id: decodeURIComponent(match[2]) };
}

export function validateTimestamp(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("invalid activity timestamp");
  }
}

export function compareRecent(left: Position, right: Position): number {
  return (right.recordedAt - left.recordedAt) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}
