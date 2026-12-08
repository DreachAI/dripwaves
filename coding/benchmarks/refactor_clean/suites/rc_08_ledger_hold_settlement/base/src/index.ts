import { FundingService } from "./funding.ts";
import { ReceiptBook, copyReceipt } from "./receipts.ts";
import { SettlementManager } from "./settlement.ts";
import { AccountRepository } from "./store.ts";
import type { Account, Balance, Command, Ledger, Mutation, Operation, Receipt, Result } from "./model.ts";
export type { Balance, Code, Command, Ledger, Operation, Receipt, Result } from "./model.ts";

class LedgerGateway {
  private readonly repository = new AccountRepository();
  private readonly journal = new ReceiptBook();
  private readonly funding = new FundingService();
  private readonly settlement = new SettlementManager();

  private mutate(account: Account, op: Operation): Mutation {
    if (op.kind === "credit") {
      return this.funding.credit(account, op);
    }
    if (op.kind === "hold") {
      return this.funding.hold(account, op);
    }
    if (op.kind === "settle") {
      return this.settlement.settle(account, op.hold);
    }
    return this.settlement.release(account, op.hold);
  }
  apply(ledger: Ledger, command: Command): Result {
    const op = command.operation;
    if (!command.tenant || !command.key || (op.kind !== "credit" && !op.hold)) {
      return { ok: false, code: "BAD_KEY" };
    }
    const account = this.repository.fetch(ledger, command.tenant);
    const signature = this.journal.key(op);
    const existing = this.journal.check(account, command, ledger, signature);
    if (existing !== undefined) {
      return existing;
    }
    if (account.balance.version !== command.expectedVersion || account.balance.version === Number.MAX_SAFE_INTEGER) {
      return { ok: false, code: "VERSION" };
    }
    const response = this.mutate(account, op);
    if (!response.ok) {
      return response;
    }
    const receipt: Receipt = {
      key: command.key,
      kind: op.kind,
      fee: response.fee,
      balance: response.balance,
    };
    const receipts = new Map(account.receipts);
    receipts.set(command.key, { signature: signature, receipt: receipt });
    const next = this.repository.persist(ledger, command.tenant, {
      balance: response.balance,
      holds: response.holds,
      receipts: receipts,
    });
    return { ok: true, ledger: next, receipt: copyReceipt(receipt), replayed: false };
  }
}
export function createLedger(): Ledger {
  return new Map();
}
export function getBalance(ledger: Ledger, tenant: string): Balance {
  const store = new AccountRepository();
  return store.read(ledger, tenant);
}
export function applyLedger(ledger: Ledger, command: Command): Result {
  const gateway = new LedgerGateway();
  return gateway.apply(ledger, command);
}
