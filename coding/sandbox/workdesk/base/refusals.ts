export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const BLOCKED_MS = 24 * 60 * MINUTE_MS;

interface Refused<Recheck extends number | null> {
  readonly line: string;
  readonly recheckAfterMs: Recheck;
}
function no(line: string): Refused<null> {
  return { line, recheckAfterMs: null };
}
function wait(recheckAfterMs: number, line: string): Refused<number> {
  return { line, recheckAfterMs };
}

export const REFUSALS = {
  invalid_input: no("The input does not fit the operation's schema."),
  unauthenticated: no("No account in this workspace answers to that handle."),
  workspace_unknown: no("No workspace has that id."),
  workspace_suspended: no("The workspace is suspended; nothing changes until it is active again."),
  capability_off: no("The account lacks the capability the operation needs."),
  worker_only: no("Only the worker runs this operation; it is not a public door."),
  conflict: no("Someone changed this since you last saw it; reload and choose again."),
  order_unknown: no("No work order in this workspace has that id."),
  order_closed: no("The work order is done or cancelled and cannot move."),
  transition_unknown: no("The work order cannot move from its status to that one."),
  job_unknown: no("No dispatch job in this workspace has that id."),
  lost_claim: no("Another worker holds this row now."),
  insufficient_funds: no("The workspace balance does not cover the hold."),
  price_unknown: no("No price is set for that unit."),
  provider_busy: wait(MINUTE_MS, "The provider asked us to retry later."),
} as const satisfies Record<string, Refused<number | null>>;

export type Reason = keyof typeof REFUSALS;
export type Transient = {
  [R in Reason]: (typeof REFUSALS)[R]["recheckAfterMs"] extends number ? R : never;
}[Reason];
