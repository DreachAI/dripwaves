import { seatCharges } from "./proration.ts";
import type { Cycle, SeatChange } from "./proration.ts";

export interface Line {
  readonly description: string;
  readonly quantity: bigint;
  readonly amountCents: bigint;
}

export interface LineSummary extends Line {
  readonly effectiveUnitCents: bigint;
}

export interface CreditMemo {
  readonly reference: string;
  readonly cents: bigint;
}

export interface Invoice {
  readonly reference: string;
  readonly lines: readonly LineSummary[];
  readonly subtotalCents: bigint;
  readonly creditAppliedCents: bigint;
  readonly creditRemainingCents: bigint;
  readonly totalCents: bigint;
}

export function changeLines(rateCents: bigint, cycle: Cycle, change: SeatChange): readonly Line[] {
  const split = seatCharges(rateCents, cycle, change);
  return [
    { description: "Seats before change", quantity: change.beforeSeats, amountCents: split.throughChangeCents },
    { description: "Seats after change", quantity: change.afterSeats, amountCents: split.afterChangeCents },
  ];
}

function summarize(line: Line): LineSummary {
  if (!line.description.trim() || line.quantity < 0n || line.amountCents < 0n
      || (line.quantity === 0n && line.amountCents !== 0n)) {
    throw new RangeError("invalid invoice line");
  }
  return { ...line, effectiveUnitCents: line.quantity === 0n ? 0n : line.amountCents / line.quantity };
}

function creditTotal(memos: readonly CreditMemo[]): bigint {
  const seen = new Set<string>();
  let cents = 0n;
  for (const memo of memos) {
    if (!memo.reference.trim() || memo.cents < 0n || seen.has(memo.reference)) {
      throw new RangeError("invalid or repeated credit memo");
    }
    seen.add(memo.reference);
    cents += memo.cents;
  }
  return cents;
}

export function invoice(reference: string, lines: readonly Line[], memos: readonly CreditMemo[] = []): Invoice {
  if (!reference.trim()) {
    throw new RangeError("invoice reference is required");
  }
  const summaries = lines.map(summarize);
  const subtotalCents = summaries.reduce((total, line) => total + line.amountCents, 0n);
  const availableCredit = creditTotal(memos);
  const creditAppliedCents = availableCredit < subtotalCents ? availableCredit : subtotalCents;
  return {
    reference,
    lines: summaries,
    subtotalCents,
    creditAppliedCents,
    creditRemainingCents: availableCredit - creditAppliedCents,
    totalCents: subtotalCents - creditAppliedCents,
  };
}
