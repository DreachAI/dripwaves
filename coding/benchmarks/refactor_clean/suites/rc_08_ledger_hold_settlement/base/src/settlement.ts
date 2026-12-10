import type { Account, Mutation } from "./model.ts";

export class SettlementManager {
  settle(account: Account, holdId: string): Mutation {
    const record = account.holds.get(holdId);
    if (record === undefined) {
      return { ok: false, code: "MISSING" };
    }
    const balance = account.balance;
    const fees = balance.fees + record.fee;
    if (!Number.isSafeInteger(fees)) {
      return { ok: false, code: "OVERFLOW" };
    }
    const holds = new Map(account.holds);
    holds.delete(holdId);
    const outstanding = balance.reserved - record.amount - record.fee;
    return {
      ok: true,
      balance: {
        available: balance.available,
        reserved: outstanding,
        fees: fees,
        version: balance.version + 1,
      },
      fee: record.fee,
      holds: holds,
    };
  }
  release(account: Account, holdId: string): Mutation {
    const record = account.holds.get(holdId);
    if (!record) {
      return { ok: false, code: "MISSING" };
    }
    const balance = account.balance;
    const amount = record.amount + record.fee;
    const available = balance.available + amount;
    const reservations = new Map(account.holds);
    reservations.delete(holdId);
    return {
      ok: true,
      balance: {
        available: available,
        reserved: balance.reserved - amount,
        fees: balance.fees,
        version: balance.version + 1,
      },
      fee: 0,
      holds: reservations,
    };
  }
}
