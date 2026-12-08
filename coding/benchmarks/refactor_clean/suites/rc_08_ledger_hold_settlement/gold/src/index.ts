export type Operation =
  | { kind: "credit"; amount: number }
  | { kind: "hold"; hold: string; amount: number }
  | { kind: "settle" | "release"; hold: string };
export type Command = {
  tenant: string;
  key: string;
  expectedVersion: number;
  operation: Operation;
};
export type Balance = { available: number; reserved: number; fees: number; version: number };
export type Receipt = { key: string; kind: Operation["kind"]; fee: number; balance: Balance };
export type Code = "BAD_KEY" | "BAD_AMOUNT" | "VERSION" | "CONFLICT" | "EXISTS" | "MISSING" | "FUNDS" | "OVERFLOW";
export type Result = { ok: true; ledger: Ledger; receipt: Receipt; replayed: boolean } | { ok: false; code: Code };
type Hold = { amount: number; fee: number };
type Account = {
  balance: Balance;
  holds: ReadonlyMap<string, Hold>;
  receipts: ReadonlyMap<string, { signature: string; receipt: Receipt }>;
};
export type Ledger = ReadonlyMap<string, Account>;

const feePolicy = { minimum: 2, unitsPerFee: 100 };
const empty: Account = {
  balance: { available: 0, reserved: 0, fees: 0, version: 0 },
  holds: new Map(),
  receipts: new Map(),
};
const fail = (code: Code): Result => ({ ok: false, code });

export function createLedger(): Ledger {
  return new Map();
}
export function getBalance(ledger: Ledger, tenant: string): Balance {
  return { ...(ledger.get(tenant) ?? empty).balance };
}
function signature(op: Operation): string {
  return JSON.stringify([
    op.kind,
    ...(op.kind !== "credit" ? [op.hold] : []),
    ...(op.kind === "credit" || op.kind === "hold" ? [op.amount] : []),
  ]);
}
function success(ledger: Ledger, receipt: Receipt, replayed: boolean): Result {
  return { ok: true, ledger, receipt: { ...receipt, balance: { ...receipt.balance } }, replayed };
}
function reserveFee(amount: number): number {
  return Math.max(feePolicy.minimum, Math.floor((amount - 1) / feePolicy.unitsPerFee) + 1);
}
export function applyLedger(ledger: Ledger, { tenant, key, expectedVersion, operation: op }: Command): Result {
  if (!tenant || !key || (op.kind !== "credit" && !op.hold)) return fail("BAD_KEY");
  const account = ledger.get(tenant) ?? empty;
  const fingerprint = signature(op);
  const existing = account.receipts.get(key);
  if (existing) {
    return existing.signature === fingerprint ? success(ledger, existing.receipt, true) : fail("CONFLICT");
  }
  const { version } = account.balance;
  if (version !== expectedVersion || version === Number.MAX_SAFE_INTEGER) return fail("VERSION");
  if ((op.kind === "credit" || op.kind === "hold") && (!Number.isSafeInteger(op.amount) || op.amount <= 0)) {
    return fail("BAD_AMOUNT");
  }

  let { available, reserved, fees } = account.balance;
  let fee = 0;
  let holds = account.holds;
  if (op.kind === "credit") {
    available += op.amount;
    if (!Number.isSafeInteger(available + reserved)) return fail("OVERFLOW");
  } else if (op.kind === "hold") {
    if (holds.has(op.hold)) return fail("EXISTS");
    fee = reserveFee(op.amount);
    const charge = op.amount + fee;
    if (charge > available) return fail("FUNDS");
    available -= charge;
    reserved += charge;
    holds = new Map(holds).set(op.hold, { amount: op.amount, fee });
  } else {
    const record = holds.get(op.hold);
    if (!record) return fail("MISSING");
    const charge = record.amount + record.fee;
    reserved -= charge;
    if (op.kind === "release") {
      available += charge;
    } else {
      fee = record.fee;
      fees += fee;
      if (!Number.isSafeInteger(fees)) return fail("OVERFLOW");
    }
    const remaining = new Map(holds);
    remaining.delete(op.hold);
    holds = remaining;
  }
  const balance = { available, reserved, fees, version: version + 1 };
  const receipt = { key, kind: op.kind, fee, balance };
  const receipts = new Map(account.receipts).set(key, { signature: fingerprint, receipt });
  return success(new Map(ledger).set(tenant, { balance, holds, receipts }), receipt, false);
}
