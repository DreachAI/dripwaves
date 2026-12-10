#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Currency {
    pub code: String,
    pub minor_units: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Money {
    pub amount: i64,
    pub currency: Currency,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MoneyError {
    InvalidCurrency,
    InvalidScale,
    CurrencyMismatch,
    Overflow,
    DivisionByZero,
    EmptyRatios,
    NegativeRatio,
    ZeroRatioSum,
    InvalidFormat,
}

fn validate_currency(c: &Currency) -> Result<(), MoneyError> {
    if c.code.len() != 3 || !c.code.bytes().all(|b| b.is_ascii_uppercase()) {
        return Err(MoneyError::InvalidCurrency);
    }
    if c.minor_units > 6 {
        return Err(MoneyError::InvalidScale);
    }
    Ok(())
}

pub fn create_money(amount: i64, currency: Currency) -> Result<Money, MoneyError> {
    validate_currency(&currency)?;
    Ok(Money { amount, currency })
}

fn ensure_same_currency(a: &Money, b: &Money) -> Result<(), MoneyError> {
    if a.currency != b.currency {
        return Err(MoneyError::CurrencyMismatch);
    }
    Ok(())
}

pub fn add_money(a: &Money, b: &Money) -> Result<Money, MoneyError> {
    ensure_same_currency(a, b)?;
    let amount = a.amount.checked_add(b.amount).ok_or(MoneyError::Overflow)?;
    Ok(Money {
        amount,
        currency: a.currency.clone(),
    })
}

pub fn sub_money(a: &Money, b: &Money) -> Result<Money, MoneyError> {
    ensure_same_currency(a, b)?;
    let amount = a.amount.checked_sub(b.amount).ok_or(MoneyError::Overflow)?;
    Ok(Money {
        amount,
        currency: a.currency.clone(),
    })
}

/// Multiply amount by `num / den` using exact integer half-to-even (banker's) rounding.
pub fn mul_ratio_bankers(money: &Money, num: i64, den: i64) -> Result<Money, MoneyError> {
    if den == 0 {
        return Err(MoneyError::DivisionByZero);
    }
    let mut n = (money.amount as i128) * (num as i128);
    let mut d = den as i128;
    if d < 0 {
        n = -n;
        d = -d;
    }
    let sign: i128 = if n < 0 { -1 } else { 1 };
    let abs_n = n.unsigned_abs();
    let abs_d = d as u128;
    let q = abs_n / abs_d;
    let r = abs_n % abs_d;
    let twice_r = r.checked_mul(2).unwrap_or(u128::MAX);
    let rounded_abs = if twice_r > abs_d {
        q + 1
    } else if twice_r < abs_d {
        q
    } else if q % 2 == 1 {
        q + 1
    } else {
        q
    };
    let signed = if sign < 0 {
        -(rounded_abs as i128)
    } else {
        rounded_abs as i128
    };
    let amount = i64::try_from(signed).map_err(|_| MoneyError::Overflow)?;
    Ok(Money {
        amount,
        currency: money.currency.clone(),
    })
}

/// Allocate `money` across `ratios` without penny loss using largest-remainder (Hamilton) method.
/// Ties in remainder break deterministically by lowest original index.
pub fn allocate(money: &Money, ratios: &[i64]) -> Result<Vec<Money>, MoneyError> {
    if ratios.is_empty() {
        return Err(MoneyError::EmptyRatios);
    }
    let mut total_ratio: i128 = 0;
    for &r in ratios {
        if r < 0 {
            return Err(MoneyError::NegativeRatio);
        }
        total_ratio += r as i128;
    }
    if total_ratio == 0 {
        return Err(MoneyError::ZeroRatioSum);
    }

    let total_amount = money.amount as i128;
    let sign: i128 = if total_amount < 0 { -1 } else { 1 };
    let abs_total = total_amount.unsigned_abs();
    let denom = total_ratio as u128;

    let mut shares: Vec<u128> = Vec::with_capacity(ratios.len());
    let mut remainders: Vec<(u128, usize)> = Vec::with_capacity(ratios.len());
    let mut allocated_abs: u128 = 0;

    for (idx, &r) in ratios.iter().enumerate() {
        let prod = abs_total * (r as u128);
        let q = prod / denom;
        let rem = prod % denom;
        shares.push(q);
        remainders.push((rem, idx));
        allocated_abs += q;
    }

    let leftover = (abs_total - allocated_abs) as usize;
    remainders.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    for &(_, idx) in remainders.iter().take(leftover) {
        shares[idx] += 1;
    }

    let mut out = Vec::with_capacity(ratios.len());
    for s in shares {
        let signed = if sign < 0 { -(s as i128) } else { s as i128 };
        let amount = i64::try_from(signed).map_err(|_| MoneyError::Overflow)?;
        out.push(Money {
            amount,
            currency: money.currency.clone(),
        });
    }
    Ok(out)
}

pub fn format_money(money: &Money) -> String {
    let neg = money.amount < 0;
    let abs = money.amount.unsigned_abs();
    let prefix = if neg { "-" } else { "" };
    if money.currency.minor_units == 0 {
        return format!("{prefix}{} {abs}", money.currency.code);
    }
    let scale = 10u64.pow(money.currency.minor_units as u32);
    let major = abs / scale;
    let minor = abs % scale;
    format!(
        "{prefix}{} {major}.{minor:0width$}",
        money.currency.code,
        width = money.currency.minor_units as usize
    )
}

pub fn parse_money(input: &str, minor_units: u8) -> Result<Money, MoneyError> {
    if minor_units > 6 {
        return Err(MoneyError::InvalidScale);
    }
    let (neg, rest) = match input.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, input),
    };
    let (code, num_str) = rest.split_once(' ').ok_or(MoneyError::InvalidFormat)?;
    let currency = Currency {
        code: code.to_string(),
        minor_units,
    };
    validate_currency(&currency)?;
    if num_str.is_empty() {
        return Err(MoneyError::InvalidFormat);
    }

    let scale = 10u128.pow(minor_units as u32);
    let abs_amount: u128 = if minor_units == 0 {
        if !num_str.bytes().all(|b| b.is_ascii_digit()) {
            return Err(MoneyError::InvalidFormat);
        }
        num_str.parse::<u128>().map_err(|_| MoneyError::Overflow)?
    } else {
        let (maj_s, min_s) = num_str.split_once('.').ok_or(MoneyError::InvalidFormat)?;
        if maj_s.is_empty()
            || min_s.len() != minor_units as usize
            || !maj_s.bytes().all(|b| b.is_ascii_digit())
            || !min_s.bytes().all(|b| b.is_ascii_digit())
        {
            return Err(MoneyError::InvalidFormat);
        }
        let maj = maj_s.parse::<u128>().map_err(|_| MoneyError::Overflow)?;
        let min = min_s.parse::<u128>().map_err(|_| MoneyError::Overflow)?;
        maj.checked_mul(scale)
            .and_then(|v| v.checked_add(min))
            .ok_or(MoneyError::Overflow)?
    };

    let amount: i64 = if neg {
        if abs_amount == (i64::MAX as u128) + 1 {
            i64::MIN
        } else if abs_amount <= i64::MAX as u128 {
            -(abs_amount as i64)
        } else {
            return Err(MoneyError::Overflow);
        }
    } else {
        i64::try_from(abs_amount).map_err(|_| MoneyError::Overflow)?
    };

    Ok(Money { amount, currency })
}
