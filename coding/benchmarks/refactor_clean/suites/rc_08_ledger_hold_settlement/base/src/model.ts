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
export type Hold = { amount: number; fee: number };
export type StoredReceipt = { signature: string; receipt: Receipt };
export type Account = {
  balance: Balance;
  holds: ReadonlyMap<string, Hold>;
  receipts: ReadonlyMap<string, StoredReceipt>;
};
export type Ledger = ReadonlyMap<string, Account>;
export type Mutation =
  | { ok: true; balance: Balance; holds: ReadonlyMap<string, Hold>; fee: number }
  | { ok: false; code: Code };
