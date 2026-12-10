/** Cycle boundaries are integer service days; endDay is exclusive. */
export interface Cycle {
  readonly startDay: number;
  readonly endDay: number;
}

export interface CycleSplit {
  readonly throughChangeCents: bigint;
  readonly afterChangeCents: bigint;
}

function day(value: number): bigint {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError("service day must be a safe integer");
  }
  return BigInt(value);
}

export function prorate(cents: bigint, cycle: Cycle, throughDay: number): CycleSplit {
  const start = day(cycle.startDay);
  const end = day(cycle.endDay);
  const through = day(throughDay);
  if (cents < 0n || end <= start || through < start || through > end) {
    throw new RangeError("invalid cycle, cutover or amount");
  }
  const duration = end - start;
  const numerator = cents * (through - start);
  const quotient = numerator / duration;
  const twiceRemainder = 2n * (numerator % duration);
  const roundUp = twiceRemainder > duration || (twiceRemainder === duration && quotient % 2n !== 0n);
  const throughChangeCents = quotient + (roundUp ? 1n : 0n);
  return {
    throughChangeCents,
    afterChangeCents: cents - throughChangeCents,
  };
}

export interface SeatChange {
  readonly changeDay: number;
  readonly beforeSeats: bigint;
  readonly afterSeats: bigint;
}

export function seatCharges(rateCents: bigint, cycle: Cycle, change: SeatChange): CycleSplit {
  if (change.beforeSeats < 0n || change.afterSeats < 0n) {
    throw new RangeError("seat count must be nonnegative");
  }
  const before = prorate(rateCents * change.beforeSeats, cycle, change.changeDay);
  const after = prorate(rateCents * change.afterSeats, cycle, change.changeDay);
  return { throughChangeCents: before.throughChangeCents, afterChangeCents: after.afterChangeCents };
}
