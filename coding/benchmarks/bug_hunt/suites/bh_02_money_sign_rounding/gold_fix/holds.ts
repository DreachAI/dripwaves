import { add, money } from "./money.ts";
import type { Currency, Money } from "./money.ts";

export type HoldState = "reserved" | "captured" | "released";

export interface Hold {
  readonly id: string;
  readonly amount: Money;
  readonly state: HoldState;
}

export class SettlementAccount {
  private readonly holds = new Map<string, Hold>();
  private settledCents: number;
  private reservedCents = 0;
  readonly currency: Currency;

  constructor(opening: Money) {
    if (opening.cents < 0) {
      throw new RangeError("opening balance must not be negative");
    }
    this.currency = opening.currency;
    this.settledCents = money(opening.cents, this.currency).cents;
  }

  available(): Money {
    return money(this.settledCents - this.reservedCents, this.currency);
  }

  settled(): Money {
    return money(this.settledCents, this.currency);
  }

  credit(amount: Money): Money {
    if (amount.cents <= 0) {
      throw new RangeError("credit must be positive");
    }
    const next = add(this.settled(), amount);
    this.settledCents = next.cents;
    return next;
  }

  reserve(id: string, amount: Money): Hold {
    if (!id.trim() || this.holds.has(id)) {
      throw new RangeError("hold id unavailable");
    }
    if (amount.currency !== this.currency) {
      throw new RangeError("currency mismatch");
    }
    if (!Number.isSafeInteger(amount.cents) || amount.cents <= 0 || amount.cents > this.available().cents) {
      throw new RangeError("hold must be positive and covered by available funds");
    }
    const hold: Hold = { id, amount: money(amount.cents, this.currency), state: "reserved" };
    this.reservedCents += amount.cents;
    this.holds.set(id, hold);
    return this.copy(hold);
  }

  capture(id: string): Hold {
    return this.finish(id, "captured");
  }

  release(id: string): Hold {
    return this.finish(id, "released");
  }

  private finish(id: string, state: Exclude<HoldState, "reserved">): Hold {
    const hold = this.holds.get(id);
    if (!hold || hold.state !== "reserved") {
      throw new RangeError("hold is not reserved");
    }
    this.reservedCents -= hold.amount.cents;
    if (state === "captured") {
      this.settledCents -= hold.amount.cents;
    }
    const closed: Hold = { ...hold, state };
    this.holds.set(id, closed);
    return this.copy(closed);
  }

  private copy(hold: Hold): Hold {
    return { ...hold, amount: { ...hold.amount } };
  }
}
