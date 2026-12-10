import type { Hold, Terms } from "./terms.ts";
import { checkTerms, digest, feeShare, formatAvailable } from "./terms.ts";

interface Receipt {
  readonly digest: string;
  readonly opening: Hold;
}

export class EscrowLedger {
  private readonly accounts = new Map<string, bigint>();
  private readonly holds = new Map<string, Hold>();
  private readonly receipts = new Map<string, Receipt>();
  private fees = 0n;

  openAccount(id: string, availableCents: bigint): void {
    if (!id.trim() || this.accounts.has(id)) {
      throw new RangeError("account id unavailable");
    }
    this.accounts.set(id, availableCents);
  }

  available(id: string): bigint {
    const cents = this.accounts.get(id);
    if (cents === undefined) {
      throw new RangeError("unknown account");
    }
    return cents;
  }

  display(id: string): string {
    return formatAvailable(this.available(id));
  }

  feeBalance(): bigint {
    return this.fees;
  }

  place(key: string, terms: Terms): Hold {
    checkTerms(terms);
    if (!key.trim()) {
      throw new RangeError("receipt key required");
    }
    const payloadDigest = digest(terms);
    const existing = this.receipts.get(key);
    if (existing) {
      if (existing.digest !== payloadDigest) {
        throw new RangeError("receipt key already describes a different hold");
      }
      return { ...existing.opening };
    }
    if (this.holds.has(terms.id)) {
      throw new RangeError("hold id already in use");
    }
    this.available(terms.destination);
    const remaining = this.available(terms.source) - terms.cents - terms.feeCents;
    if (remaining < 0n) {
      throw new RangeError("not enough available funds");
    }
    const opening: Hold = { ...terms, status: "open", refundedCents: 0n, refundedFeeCents: 0n };
    this.accounts.set(terms.source, remaining);
    this.holds.set(terms.id, opening);
    this.receipts.set(key, { digest: payloadDigest, opening });
    return { ...opening };
  }

  capture(id: string): Hold {
    const hold = this.get(id);
    if (hold.status !== "open") {
      throw new RangeError("only open holds can be captured");
    }
    this.accounts.set(hold.destination, this.available(hold.destination) + hold.cents);
    this.fees += hold.feeCents;
    return this.save({ ...hold, status: "captured" });
  }

  release(id: string): Hold {
    const hold = this.get(id);
    if (hold.status !== "open") {
      return { ...hold };
    }
    this.accounts.set(hold.source, this.available(hold.source) + hold.cents + hold.feeCents);
    return this.save({ ...hold, status: "released" });
  }

  refund(id: string, cents: bigint): Hold {
    const hold = this.get(id);
    if (hold.status !== "captured" || cents <= 0n || hold.refundedCents + cents > hold.cents) {
      throw new RangeError("invalid refund amount or hold status");
    }
    const destinationAfter = this.available(hold.destination) - cents;
    if (destinationAfter < 0n) {
      throw new RangeError("destination cannot cover refund");
    }
    const refundedCents = hold.refundedCents + cents;
    const refundedFeeCents = feeShare(refundedCents, hold);
    const feeCents = refundedFeeCents - hold.refundedFeeCents;
    this.accounts.set(hold.source, this.available(hold.source) + cents + feeCents);
    this.accounts.set(hold.destination, destinationAfter);
    this.fees -= feeCents;
    return this.save({ ...hold, refundedCents, refundedFeeCents });
  }

  sweep(now: number): readonly string[] {
    if (!Number.isSafeInteger(now) || now < 0) {
      throw new RangeError("invalid expiry time");
    }
    const released = [];
    for (const hold of this.holds.values()) {
      if (hold.status === "open" && hold.expiresAt <= now) {
        this.release(hold.id);
        released.push(hold.id);
      }
    }
    return released;
  }

  private get(id: string): Hold {
    const hold = this.holds.get(id);
    if (!hold) {
      throw new RangeError("unknown escrow hold");
    }
    return hold;
  }

  private save(hold: Hold): Hold {
    this.holds.set(hold.id, hold);
    return { ...hold };
  }
}
