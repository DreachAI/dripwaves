import type { Account, Command, Ledger, Operation, Receipt, Result } from "./model.ts";

export function copyReceipt(receipt: Receipt): Receipt {
  const copiedBalance = { ...receipt.balance };
  return {
    key: receipt.key,
    kind: receipt.kind,
    fee: receipt.fee,
    balance: copiedBalance,
  };
}
export class ReceiptBook {
  key(operation: Operation): string {
    if (operation.kind === "credit") {
      return JSON.stringify([operation.kind, operation.amount]);
    }
    if (operation.kind === "hold") {
      return JSON.stringify([operation.kind, operation.hold, operation.amount]);
    }
    return JSON.stringify([operation.kind, operation.hold]);
  }
  check(account: Account, command: Command, ledger: Ledger, signature: string): Result | undefined {
    const old = account.receipts.get(command.key);
    if (old !== undefined) {
      if (old.signature !== signature) {
        return { ok: false, code: "CONFLICT" };
      }
      const result = copyReceipt(old.receipt);
      return { ok: true, ledger: ledger, receipt: result, replayed: true };
    }
    return undefined;
  }
}
