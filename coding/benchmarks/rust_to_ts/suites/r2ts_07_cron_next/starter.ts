export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type CronError =
  | "WrongFieldCount"
  | "InvalidToken"
  | "InvalidNumber"
  | "OutOfRange"
  | "InvalidRange"
  | "InvalidStep"
  | "NoMatchingDate";

export interface CronSchedule {
  readonly minutes: bigint;
  readonly hours: number;
  readonly dom: number;
  readonly months: number;
  readonly dow: number;
  readonly domWildcard: boolean;
  readonly dowWildcard: boolean;
}

export function parseCron(expr: string): Result<CronSchedule, CronError> {
  void expr;
  throw new Error("not implemented");
}

export function matchesTimestamp(schedule: CronSchedule, epochSec: bigint): boolean {
  void schedule;
  void epochSec;
  throw new Error("not implemented");
}

export function nextAfter(schedule: CronSchedule, epochSec: bigint): Result<bigint, CronError> {
  void schedule;
  void epochSec;
  throw new Error("not implemented");
}
