export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export interface Currency {
  readonly code: string;
  readonly minorUnits: number;
}

export interface Money {
  readonly amount: bigint;
  readonly currency: Currency;
}

export type MoneyError =
  | "InvalidCurrency"
  | "InvalidScale"
  | "CurrencyMismatch"
  | "Overflow"
  | "DivisionByZero"
  | "EmptyRatios"
  | "NegativeRatio"
  | "ZeroRatioSum"
  | "InvalidFormat";

export function createMoney(amount: bigint, currency: Currency): Result<Money, MoneyError> {
  void amount;
  void currency;
  throw new Error("not implemented");
}

export function addMoney(a: Money, b: Money): Result<Money, MoneyError> {
  void a;
  void b;
  throw new Error("not implemented");
}

export function subMoney(a: Money, b: Money): Result<Money, MoneyError> {
  void a;
  void b;
  throw new Error("not implemented");
}

export function mulRatioBankers(money: Money, num: bigint, den: bigint): Result<Money, MoneyError> {
  void money;
  void num;
  void den;
  throw new Error("not implemented");
}

export function allocate(money: Money, ratios: readonly bigint[]): Result<Money[], MoneyError> {
  void money;
  void ratios;
  throw new Error("not implemented");
}

export function formatMoney(money: Money): string {
  void money;
  throw new Error("not implemented");
}

export function parseMoney(input: string, minorUnits: number): Result<Money, MoneyError> {
  void input;
  void minorUnits;
  throw new Error("not implemented");
}
