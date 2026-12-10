#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CronError {
    WrongFieldCount,
    InvalidToken,
    InvalidNumber,
    OutOfRange,
    InvalidRange,
    InvalidStep,
    NoMatchingDate,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CronSchedule {
    pub minutes: u64,       // bits 0..=59
    pub hours: u32,         // bits 0..=23
    pub dom: u32,           // bits 1..=31
    pub months: u16,        // bits 1..=12
    pub dow: u8,            // bits 0..=6 (0 = Sun)
    pub dom_wildcard: bool, // true if field was literally "*" (not "*/2" or "1-31")
    pub dow_wildcard: bool,
}

fn month_name(s: &str) -> Option<u32> {
    match s.to_ascii_uppercase().as_str() {
        "JAN" => Some(1),
        "FEB" => Some(2),
        "MAR" => Some(3),
        "APR" => Some(4),
        "MAY" => Some(5),
        "JUN" => Some(6),
        "JUL" => Some(7),
        "AUG" => Some(8),
        "SEP" => Some(9),
        "OCT" => Some(10),
        "NOV" => Some(11),
        "DEC" => Some(12),
        _ => None,
    }
}

fn dow_name(s: &str) -> Option<u32> {
    match s.to_ascii_uppercase().as_str() {
        "SUN" => Some(0),
        "MON" => Some(1),
        "TUE" => Some(2),
        "WED" => Some(3),
        "THU" => Some(4),
        "FRI" => Some(5),
        "SAT" => Some(6),
        _ => None,
    }
}

#[derive(Clone, Copy)]
enum FieldKind {
    Minute,
    Hour,
    Dom,
    Month,
    Dow,
}

fn parse_atom(s: &str, kind: FieldKind, min: u32, max: u32) -> Result<u32, CronError> {
    if s.is_empty() {
        return Err(CronError::InvalidToken);
    }
    let named = match kind {
        FieldKind::Month => month_name(s),
        FieldKind::Dow => dow_name(s),
        _ => None,
    };
    let val = if let Some(n) = named {
        n
    } else {
        if !s.bytes().all(|b| b.is_ascii_digit()) {
            return Err(CronError::InvalidNumber);
        }
        s.parse::<u32>().map_err(|_| CronError::OutOfRange)?
    };
    if val < min || val > max {
        return Err(CronError::OutOfRange);
    }
    Ok(val)
}

fn parse_field(field: &str, kind: FieldKind, min: u32, max: u32) -> Result<u64, CronError> {
    if field.is_empty() {
        return Err(CronError::InvalidToken);
    }
    let mut mask: u64 = 0;
    for part in field.split(',') {
        if part.is_empty() {
            return Err(CronError::InvalidToken);
        }
        let (base, step) = match part.split_once('/') {
            Some((left, right)) => {
                if right.is_empty() || !right.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(CronError::InvalidStep);
                }
                let s = right.parse::<u32>().map_err(|_| CronError::InvalidStep)?;
                if s == 0 {
                    return Err(CronError::InvalidStep);
                }
                (left, s)
            }
            None => (part, 1u32),
        };

        let (start, end) = if base == "*" {
            (min, max)
        } else if let Some((l, r)) = base.split_once('-') {
            let s = parse_atom(l, kind, min, max)?;
            let e = parse_atom(r, kind, min, max)?;
            if s > e {
                return Err(CronError::InvalidRange);
            }
            (s, e)
        } else {
            let s = parse_atom(base, kind, min, max)?;
            if part.contains('/') {
                (s, max)
            } else {
                (s, s)
            }
        };

        let mut v = start;
        while v <= end {
            let bit = match kind {
                FieldKind::Dow if v == 7 => 0,
                _ => v,
            };
            mask |= 1u64 << bit;
            match v.checked_add(step) {
                Some(next) => v = next,
                None => break,
            }
        }
    }
    Ok(mask)
}

pub fn parse_cron(expr: &str) -> Result<CronSchedule, CronError> {
    let parts: Vec<&str> = expr.split_whitespace().collect();
    if parts.len() != 5 {
        return Err(CronError::WrongFieldCount);
    }
    let minutes = parse_field(parts[0], FieldKind::Minute, 0, 59)?;
    let hours = parse_field(parts[1], FieldKind::Hour, 0, 23)? as u32;
    let dom = parse_field(parts[2], FieldKind::Dom, 1, 31)? as u32;
    let months = parse_field(parts[3], FieldKind::Month, 1, 12)? as u16;
    let dow = parse_field(parts[4], FieldKind::Dow, 0, 7)? as u8;
    Ok(CronSchedule {
        minutes,
        hours,
        dom,
        months,
        dow,
        dom_wildcard: parts[2] == "*",
        dow_wildcard: parts[4] == "*",
    })
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Howard Hinnant's civil calendar conversion: days since 1970-01-01 -> (year, month 1..=12, day 1..=31)
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (year, m as u32, d as u32)
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let d = day as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

/// 1970-01-01 was Thursday (4). Returns 0=Sun..=6=Sat.
fn dow_from_days(days: i64) -> u32 {
    (days + 4).rem_euclid(7) as u32
}

fn day_matches(schedule: &CronSchedule, dom: u32, dow: u32) -> bool {
    let dom_ok = (schedule.dom & (1u32 << dom)) != 0;
    let dow_ok = (schedule.dow & (1u8 << dow)) != 0;
    if !schedule.dom_wildcard && !schedule.dow_wildcard {
        dom_ok || dow_ok
    } else {
        dom_ok && dow_ok
    }
}

pub fn matches_timestamp(schedule: &CronSchedule, epoch_sec: i64) -> bool {
    if epoch_sec.rem_euclid(60) != 0 {
        return false;
    }
    let days = epoch_sec.div_euclid(86_400);
    let sec_of_day = epoch_sec.rem_euclid(86_400);
    let hour = (sec_of_day / 3600) as u32;
    let minute = ((sec_of_day % 3600) / 60) as u32;
    let (_, month, dom) = civil_from_days(days);
    let dow = dow_from_days(days);

    (schedule.months & (1u16 << month)) != 0
        && day_matches(schedule, dom, dow)
        && (schedule.hours & (1u32 << hour)) != 0
        && (schedule.minutes & (1u64 << minute)) != 0
}

fn next_set_bit(mask: u64, from: u32, max: u32) -> Option<u32> {
    let mut v = from;
    while v <= max {
        if (mask & (1u64 << v)) != 0 {
            return Some(v);
        }
        v += 1;
    }
    None
}

pub fn next_after(schedule: &CronSchedule, epoch_sec: i64) -> Result<i64, CronError> {
    // Strictly after epoch_sec, aligned to whole minute.
    let candidate_sec = epoch_sec.div_euclid(60) * 60 + 60;
    let days = candidate_sec.div_euclid(86_400);
    let sec_of_day = candidate_sec.rem_euclid(86_400);
    let (mut year, mut month, mut day) = civil_from_days(days);
    let mut hour = (sec_of_day / 3600) as u32;
    let mut minute = ((sec_of_day % 3600) / 60) as u32;

    let max_year = year + 8;
    while year <= max_year {
        if (schedule.months & (1u16 << month)) == 0 {
            match next_set_bit(schedule.months as u64, month + 1, 12) {
                Some(m) => {
                    month = m;
                    day = 1;
                    hour = 0;
                    minute = 0;
                }
                None => {
                    year += 1;
                    month = 1;
                    day = 1;
                    hour = 0;
                    minute = 0;
                }
            }
            continue;
        }

        let dim = days_in_month(year, month);
        if day > dim {
            month += 1;
            if month > 12 {
                year += 1;
                month = 1;
            }
            day = 1;
            hour = 0;
            minute = 0;
            continue;
        }

        let cur_days = days_from_civil(year, month, day);
        let dow = dow_from_days(cur_days);
        if !day_matches(schedule, day, dow) {
            day += 1;
            hour = 0;
            minute = 0;
            continue;
        }

        match next_set_bit(schedule.hours as u64, hour, 23) {
            Some(h) if h > hour => {
                hour = h;
                minute = 0;
            }
            None => {
                day += 1;
                hour = 0;
                minute = 0;
                continue;
            }
            Some(_) => {}
        }

        match next_set_bit(schedule.minutes, minute, 59) {
            Some(m) => {
                let ts = cur_days * 86_400 + (hour as i64) * 3600 + (m as i64) * 60;
                return Ok(ts);
            }
            None => {
                hour += 1;
                minute = 0;
                if hour >= 24 {
                    day += 1;
                    hour = 0;
                }
            }
        }
    }
    Err(CronError::NoMatchingDate)
}
