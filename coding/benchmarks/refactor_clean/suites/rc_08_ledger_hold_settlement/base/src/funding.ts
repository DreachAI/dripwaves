import type { Account, Mutation, Operation } from "./model.ts";

export class FundingService {
  credit(account: Account, operation: Extract<Operation, { kind: "credit" }>): Mutation {
    const amount = operation.amount;
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      return { ok: false, code: "BAD_AMOUNT" };
    }
    const previous = account.balance;
    const available = previous.available + amount;
    if (!Number.isSafeInteger(available + previous.reserved)) {
      return { ok: false, code: "OVERFLOW" };
    }
    return {
      ok: true,
      balance: {
        available: available,
        reserved: previous.reserved,
        fees: previous.fees,
        version: previous.version + 1,
      },
      fee: 0,
      holds: account.holds,
    };
  }
  hold(account: Account, operation: Extract<Operation, { kind: "hold" }>): Mutation {
    if (!Number.isSafeInteger(operation.amount) || operation.amount <= 0) {
      return { ok: false, code: "BAD_AMOUNT" };
    }
    if (account.holds.has(operation.hold)) {
      return { ok: false, code: "EXISTS" };
    }
    let fee = Math.floor((operation.amount - 1) / 100) + 1;
    if (fee < 2) {
      fee = 2;
    }
    const charge = operation.amount + fee;
    const previous = account.balance;
    if (charge > previous.available) {
      return { ok: false, code: "FUNDS" };
    }
    const held = new Map(account.holds);
    held.set(operation.hold, { amount: operation.amount, fee: fee });
    return {
      ok: true,
      balance: {
        available: previous.available - charge,
        reserved: previous.reserved + charge,
        fees: previous.fees,
        version: previous.version + 1,
      },
      fee: fee,
      holds: held,
    };
  }
}
