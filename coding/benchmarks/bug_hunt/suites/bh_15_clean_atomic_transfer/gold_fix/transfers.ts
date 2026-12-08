import { OrderedLocks } from "./locks.ts";

export type Currency = "USD" | "EUR" | "GBP";

export interface Account {
  readonly balanceCents: bigint;
  readonly currency: Currency;
}

export interface Transfer {
  readonly key: string;
  readonly source: string;
  readonly destination: string;
  readonly cents: bigint;
}

export interface Receipt extends Transfer {
  readonly sourceAfter: bigint;
  readonly destinationAfter: bigint;
}

interface Book {
  readonly accounts: Map<string, Account>;
  readonly receipts: Map<string, Receipt>;
  readonly locks: OrderedLocks;
}

export class Transfers {
  private readonly books = new Map<string, Book>();

  open(workspaceId: string, accountId: string, opening: Account): void {
    if (!workspaceId.trim() || !accountId.trim() || opening.balanceCents < 0n) {
      throw new RangeError("invalid opening account");
    }
    let book = this.books.get(workspaceId);
    if (!book) {
      book = { accounts: new Map(), receipts: new Map(), locks: new OrderedLocks() };
      this.books.set(workspaceId, book);
    }
    if (book.accounts.has(accountId)) {
      throw new RangeError("account already exists");
    }
    book.accounts.set(accountId, { ...opening });
  }

  balance(workspaceId: string, accountId: string): Account {
    return { ...this.account(this.book(workspaceId), accountId) };
  }

  async transfer(workspaceId: string, input: Transfer): Promise<Receipt> {
    const { key, source, destination, cents } = input;
    if (!key.trim() || source === destination || cents <= 0n) {
      throw new RangeError("transfer requires a key, distinct accounts and positive cents");
    }
    const book = this.book(workspaceId);
    return book.locks.run([source, destination], () => {
      // No suspension between receipt lookup, the two postings and the receipt write.
      const existing = book.receipts.get(key);
      if (existing) {
        if (existing.source !== source || existing.destination !== destination || existing.cents !== cents) {
          throw new RangeError("idempotency key already used for a different transfer");
        }
        return { ...existing };
      }
      const from = this.account(book, source);
      const to = this.account(book, destination);
      if (from.currency !== to.currency || from.balanceCents < cents) {
        throw new RangeError("accounts must share currency and source must cover the transfer");
      }
      const sourceAfter = from.balanceCents - cents;
      const destinationAfter = to.balanceCents + cents;
      const receipt: Receipt = { key, source, destination, cents, sourceAfter, destinationAfter };
      book.accounts.set(source, { ...from, balanceCents: sourceAfter });
      book.accounts.set(destination, { ...to, balanceCents: destinationAfter });
      book.receipts.set(key, receipt);
      return { ...receipt };
    });
  }

  private book(workspaceId: string): Book {
    const book = this.books.get(workspaceId);
    if (!book) {
      throw new RangeError("unknown workspace");
    }
    return book;
  }

  private account(book: Book, id: string): Account {
    const account = book.accounts.get(id);
    if (!account) {
      throw new RangeError("unknown account");
    }
    return account;
  }
}
