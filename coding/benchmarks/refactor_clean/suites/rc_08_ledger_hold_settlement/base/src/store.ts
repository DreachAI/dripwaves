import type { Account, Balance, Ledger } from "./model.ts";

export class AccountRepository {
  fetch(ledger: Ledger, tenant: string): Account {
    const existing = ledger.get(tenant);
    if (existing !== undefined) {
      return existing;
    }
    return {
      balance: { available: 0, reserved: 0, fees: 0, version: 0 },
      holds: new Map(),
      receipts: new Map(),
    };
  }
  read(ledger: Ledger, tenant: string): Balance {
    const account = this.fetch(ledger, tenant);
    const balance = account.balance;
    return {
      available: balance.available,
      reserved: balance.reserved,
      fees: balance.fees,
      version: balance.version,
    };
  }
  persist(ledger: Ledger, tenant: string, account: Account): Ledger {
    const next = new Map(ledger);
    next.set(tenant, account);
    return next;
  }
}
