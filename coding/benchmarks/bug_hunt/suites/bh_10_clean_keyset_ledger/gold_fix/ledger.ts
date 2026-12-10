import { decodeCursor, encodeCursor, recency } from "./cursor.ts";
import type { PostingKey, Scope } from "./cursor.ts";

export interface LedgerEntry extends PostingKey {
  readonly cents: number;
  readonly memo: string;
}

export interface LedgerQuery extends Scope {
  readonly cursor?: string;
  readonly limit: number;
}

export interface LedgerPage {
  readonly rows: readonly LedgerEntry[];
  readonly nextCursor: string | null;
  readonly pageNetCents: bigint;
}

function validateScope(scope: Scope): void {
  if (!scope.workspaceId.trim() || !scope.accountId.trim()) {
    throw new RangeError("workspace and account are required");
  }
}

function validatePosting(entry: LedgerEntry): void {
  if (!entry.id.trim() || !Number.isSafeInteger(entry.postedAt) || entry.postedAt < 0) {
    throw new RangeError("invalid ledger position");
  }
  if (!Number.isSafeInteger(entry.cents) || entry.cents === 0) {
    throw new RangeError("posting must move nonzero safe integer cents");
  }
}

/** Scope comes from the caller. A continuation never selects the workspace or account. */
export class Ledger {
  private readonly workspaces = new Map<string, Map<string, Map<string, LedgerEntry>>>();

  append(scope: Scope, entry: LedgerEntry): void {
    validateScope(scope);
    validatePosting(entry);
    let accounts = this.workspaces.get(scope.workspaceId);
    if (!accounts) {
      accounts = new Map();
      this.workspaces.set(scope.workspaceId, accounts);
    }
    let records = accounts.get(scope.accountId);
    if (!records) {
      records = new Map();
      accounts.set(scope.accountId, records);
    }
    if (records.has(entry.id)) {
      throw new RangeError("duplicate posting id");
    }
    records.set(entry.id, { ...entry });
  }

  page(query: LedgerQuery): LedgerPage {
    validateScope(query);
    if (!Number.isSafeInteger(query.limit) || query.limit < 0) {
      throw new RangeError("limit must be a nonnegative integer");
    }
    const after = query.cursor === undefined ? undefined : decodeCursor(query, query.cursor);
    const entries = this.workspaces.get(query.workspaceId)?.get(query.accountId);
    const rows = Array.from(entries?.values() ?? [])
      .filter((row) => after === undefined || recency(row, after) > 0)
      .sort(recency);
    let pageNetCents = 0n;
    const selected = rows.slice(0, query.limit).map((row) => {
      pageNetCents += BigInt(row.cents);
      return { ...row };
    });
    const last = selected.at(-1);
    return {
      rows: selected,
      nextCursor: last && rows.length > selected.length ? encodeCursor(query, last) : null,
      pageNetCents,
    };
  }
}
