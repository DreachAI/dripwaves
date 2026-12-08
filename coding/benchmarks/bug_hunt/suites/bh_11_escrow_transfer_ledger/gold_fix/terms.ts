export interface Terms {
  readonly id: string;
  readonly source: string;
  readonly destination: string;
  readonly cents: bigint;
  readonly feeCents: bigint;
  readonly expiresAt: number;
}

export interface Hold extends Terms {
  readonly status: "open" | "captured" | "released";
  readonly refundedCents: bigint;
  readonly refundedFeeCents: bigint;
}

export function checkTerms(terms: Terms): void {
  if (!terms.id.trim() || !terms.source.trim() || !terms.destination.trim() || terms.source === terms.destination
      || terms.cents <= 0n || terms.feeCents < 0n || !Number.isSafeInteger(terms.expiresAt) || terms.expiresAt < 0) {
    throw new RangeError("invalid escrow terms");
  }
}

export function digest(terms: Terms): string {
  return JSON.stringify([terms.id, terms.source, terms.destination, String(terms.cents), String(terms.feeCents),
    terms.expiresAt]);
}

export function formatAvailable(cents: bigint): string {
  const magnitude = cents < 0n ? -cents : cents;
  return `${cents < 0n ? "-" : ""}$${magnitude / 100n}.${String(magnitude % 100n).padStart(2, "0")}`;
}

export function feeShare(cents: bigint, hold: Hold): bigint {
  return (cents * hold.feeCents + hold.cents / 2n) / hold.cents;
}
