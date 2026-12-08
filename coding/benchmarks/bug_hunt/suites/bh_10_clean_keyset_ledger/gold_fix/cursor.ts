export interface Scope {
  readonly workspaceId: string;
  readonly accountId: string;
}

export interface PostingKey {
  readonly postedAt: number;
  readonly id: string;
}

export function recency(left: PostingKey, right: PostingKey): number {
  return (right.postedAt - left.postedAt) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

export function encodeCursor(scope: Scope, key: PostingKey): string {
  return encodeURIComponent(JSON.stringify([scope.workspaceId, scope.accountId, key.postedAt, key.id]));
}

export function decodeCursor(scope: Scope, cursor: string): PostingKey {
  let data: unknown;
  try {
    data = JSON.parse(decodeURIComponent(cursor));
  } catch {
    throw new RangeError("malformed ledger cursor");
  }
  if (!Array.isArray(data) || data.length !== 4) {
    throw new RangeError("malformed ledger cursor");
  }
  const workspace: unknown = data[0];
  const account: unknown = data[1];
  const time: unknown = data[2];
  const id: unknown = data[3];
  if (workspace !== scope.workspaceId || account !== scope.accountId) {
    throw new RangeError("ledger cursor belongs to another scope");
  }
  if (typeof time !== "number" || !Number.isSafeInteger(time) || time < 0 || typeof id !== "string" || !id.trim()) {
    throw new RangeError("malformed ledger position");
  }
  return { postedAt: time, id };
}
