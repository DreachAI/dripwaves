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

type FieldKind = "Minute" | "Hour" | "Dom" | "Month" | "Dow";

const MONTH_NAMES: Readonly<Record<string, number>> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

const DOW_NAMES: Readonly<Record<string, number>> = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
};

function allDigits(s: string): boolean {
  if (s.length === 0) return false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s.charCodeAt(i);
    if (ch < 48 || ch > 57) return false;
  }
  return true;
}

function splitOnce(s: string, sep: string): readonly [string, string] | null {
  const idx = s.indexOf(sep);
  if (idx === -1) return null;
  return [s.slice(0, idx), s.slice(idx + sep.length)];
}

function parseAtom(s: string, kind: FieldKind, min: number, max: number): Result<number, CronError> {
  if (s.length === 0) {
    return { ok: false, error: "InvalidToken" };
  }
  const upper = s.toUpperCase();
  let named: number | undefined;
  if (kind === "Month") {
    named = MONTH_NAMES[upper];
  } else if (kind === "Dow") {
    named = DOW_NAMES[upper];
  }

  let val: number;
  if (named !== undefined) {
    val = named;
  } else {
    if (!allDigits(s)) {
      return { ok: false, error: "InvalidNumber" };
    }
    const parsed = BigInt(s);
    if (parsed > 4294967295n) {
      return { ok: false, error: "OutOfRange" };
    }
    val = Number(parsed);
  }

  if (val < min || val > max) {
    return { ok: false, error: "OutOfRange" };
  }
  return { ok: true, value: val };
}

function parseField(field: string, kind: FieldKind, min: number, max: number): Result<bigint, CronError> {
  if (field.length === 0) {
    return { ok: false, error: "InvalidToken" };
  }
  let mask = 0n;
  for (const part of field.split(",")) {
    if (part.length === 0) {
      return { ok: false, error: "InvalidToken" };
    }
    let base = part;
    let step = 1;
    let hasStep = false;
    const slashSplit = splitOnce(part, "/");
    if (slashSplit !== null) {
      hasStep = true;
      const [left, right] = slashSplit;
      if (!allDigits(right)) {
        return { ok: false, error: "InvalidStep" };
      }
      const parsedStep = BigInt(right);
      if (parsedStep === 0n || parsedStep > 4294967295n) {
        return { ok: false, error: "InvalidStep" };
      }
      base = left;
      step = Number(parsedStep);
    }

    let start: number;
    let end: number;
    if (base === "*") {
      start = min;
      end = max;
    } else {
      const dashSplit = splitOnce(base, "-");
      if (dashSplit !== null) {
        const sRes = parseAtom(dashSplit[0], kind, min, max);
        if (!sRes.ok) return sRes;
        const eRes = parseAtom(dashSplit[1], kind, min, max);
        if (!eRes.ok) return eRes;
        if (sRes.value > eRes.value) {
          return { ok: false, error: "InvalidRange" };
        }
        start = sRes.value;
        end = eRes.value;
      } else {
        const sRes = parseAtom(base, kind, min, max);
        if (!sRes.ok) return sRes;
        start = sRes.value;
        end = hasStep ? max : sRes.value;
      }
    }

    for (let v = start; v <= end; v += step) {
      const bit = kind === "Dow" && v === 7 ? 0 : v;
      mask |= 1n << BigInt(bit);
    }
  }
  return { ok: true, value: mask };
}

export function parseCron(expr: string): Result<CronSchedule, CronError> {
  const trimmed = expr.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "WrongFieldCount" };
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) {
    return { ok: false, error: "WrongFieldCount" };
  }
  const p0 = parts[0];
  const p1 = parts[1];
  const p2 = parts[2];
  const p3 = parts[3];
  const p4 = parts[4];
  if (
    p0 === undefined ||
    p1 === undefined ||
    p2 === undefined ||
    p3 === undefined ||
    p4 === undefined
  ) {
    return { ok: false, error: "WrongFieldCount" };
  }

  const minutes = parseField(p0, "Minute", 0, 59);
  if (!minutes.ok) return minutes;
  const hours = parseField(p1, "Hour", 0, 23);
  if (!hours.ok) return hours;
  const dom = parseField(p2, "Dom", 1, 31);
  if (!dom.ok) return dom;
  const months = parseField(p3, "Month", 1, 12);
  if (!months.ok) return months;
  const dow = parseField(p4, "Dow", 0, 7);
  if (!dow.ok) return dow;

  return {
    ok: true,
    value: {
      minutes: minutes.value,
      hours: Number(hours.value),
      dom: Number(dom.value),
      months: Number(months.value),
      dow: Number(dow.value),
      domWildcard: p2 === "*",
      dowWildcard: p4 === "*",
    },
  };
}

function divEuclid(a: bigint, b: bigint): bigint {
  let q = a / b;
  const r = a % b;
  if (r < 0n) {
    q -= b > 0n ? 1n : -1n;
  }
  return q;
}

function remEuclid(a: bigint, b: bigint): bigint {
  const r = a % b;
  return r < 0n ? r + (b > 0n ? b : -b) : r;
}

function isLeapYear(year: bigint): boolean {
  return (year % 4n === 0n && year % 100n !== 0n) || year % 400n === 0n;
}

function daysInMonth(year: bigint, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return isLeapYear(year) ? 29 : 28;
    default:
      return 0;
  }
}

function civilFromDays(zIn: bigint): readonly [bigint, number, number] {
  const z = zIn + 719468n;
  const era = (z >= 0n ? z : z - 146096n) / 146097n;
  const doe = z - era * 146097n;
  const yoe = (doe - doe / 1460n + doe / 36524n - doe / 146096n) / 365n;
  const y = yoe + era * 400n;
  const doy = doe - (365n * yoe + yoe / 4n - yoe / 100n);
  const mp = (5n * doy + 2n) / 153n;
  const d = Number(doy - (153n * mp + 2n) / 5n + 1n);
  const m = Number(mp < 10n ? mp + 3n : mp - 9n);
  const year = m <= 2 ? y + 1n : y;
  return [year, m, d];
}

function daysFromCivil(year: bigint, month: number, day: number): bigint {
  const y = month <= 2 ? year - 1n : year;
  const era = (y >= 0n ? y : y - 399n) / 400n;
  const yoe = y - era * 400n;
  const m = BigInt(month);
  const d = BigInt(day);
  const doy = (153n * (m > 2n ? m - 3n : m + 9n) + 2n) / 5n + d - 1n;
  const doe = yoe * 365n + yoe / 4n - yoe / 100n + doy;
  return era * 146097n + doe - 719468n;
}

function dowFromDays(days: bigint): number {
  return Number(remEuclid(days + 4n, 7n));
}

function hasBit(mask: number | bigint, bit: number): boolean {
  return (BigInt(mask) & (1n << BigInt(bit))) !== 0n;
}

function dayMatches(schedule: CronSchedule, dom: number, dow: number): boolean {
  const domOk = hasBit(schedule.dom, dom);
  const dowOk = hasBit(schedule.dow, dow);
  if (!schedule.domWildcard && !schedule.dowWildcard) {
    return domOk || dowOk;
  }
  return domOk && dowOk;
}

export function matchesTimestamp(schedule: CronSchedule, epochSec: bigint): boolean {
  if (remEuclid(epochSec, 60n) !== 0n) {
    return false;
  }
  const days = divEuclid(epochSec, 86400n);
  const secOfDay = Number(remEuclid(epochSec, 86400n));
  const hour = Math.floor(secOfDay / 3600);
  const minute = Math.floor((secOfDay % 3600) / 60);
  const [, month, dom] = civilFromDays(days);
  const dow = dowFromDays(days);

  return (
    hasBit(schedule.months, month) &&
    dayMatches(schedule, dom, dow) &&
    hasBit(schedule.hours, hour) &&
    hasBit(schedule.minutes, minute)
  );
}

function nextSetBit(mask: bigint, from: number, max: number): number | null {
  for (let v = from; v <= max; v += 1) {
    if ((mask & (1n << BigInt(v))) !== 0n) {
      return v;
    }
  }
  return null;
}

export function nextAfter(schedule: CronSchedule, epochSec: bigint): Result<bigint, CronError> {
  const candidateSec = divEuclid(epochSec, 60n) * 60n + 60n;
  const days = divEuclid(candidateSec, 86400n);
  const secOfDay = Number(remEuclid(candidateSec, 86400n));
  let [year, month, day] = civilFromDays(days);
  let hour = Math.floor(secOfDay / 3600);
  let minute = Math.floor((secOfDay % 3600) / 60);

  const maxYear = year + 8n;
  while (year <= maxYear) {
    if (!hasBit(schedule.months, month)) {
      const nextMonth = nextSetBit(BigInt(schedule.months), month + 1, 12);
      if (nextMonth !== null) {
        month = nextMonth;
      } else {
        year += 1n;
        month = 1;
      }
      day = 1;
      hour = 0;
      minute = 0;
      continue;
    }

    const dim = daysInMonth(year, month);
    if (day > dim) {
      month += 1;
      if (month > 12) {
        year += 1n;
        month = 1;
      }
      day = 1;
      hour = 0;
      minute = 0;
      continue;
    }

    const curDays = daysFromCivil(year, month, day);
    const dow = dowFromDays(curDays);
    if (!dayMatches(schedule, day, dow)) {
      day += 1;
      hour = 0;
      minute = 0;
      continue;
    }

    const nextHour = nextSetBit(BigInt(schedule.hours), hour, 23);
    if (nextHour === null) {
      day += 1;
      hour = 0;
      minute = 0;
      continue;
    }
    if (nextHour > hour) {
      hour = nextHour;
      minute = 0;
    }

    const nextMinute = nextSetBit(schedule.minutes, minute, 59);
    if (nextMinute !== null) {
      const ts = curDays * 86400n + BigInt(hour) * 3600n + BigInt(nextMinute) * 60n;
      return { ok: true, value: ts };
    }
    hour += 1;
    minute = 0;
    if (hour >= 24) {
      day += 1;
      hour = 0;
    }
  }

  return { ok: false, error: "NoMatchingDate" };
}
