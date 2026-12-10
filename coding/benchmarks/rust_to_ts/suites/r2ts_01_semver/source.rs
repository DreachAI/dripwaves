use std::cmp::Ordering;
use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PreId {
    Numeric(u64),
    AlphaNumeric(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre: Vec<PreId>,
    pub build: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SemVerError {
    Empty,
    InvalidCore,
    LeadingZero,
    NumberOverflow,
    EmptyPreRelease,
    InvalidPreRelease,
    EmptyBuild,
    InvalidBuild,
    InvalidRange,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RangeOp {
    Exact,
    Gt,
    Gte,
    Lt,
    Lte,
    Caret,
    Tilde,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Comparator {
    pub op: RangeOp,
    pub version: SemVer,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VersionReq {
    pub groups: Vec<Vec<Comparator>>,
}

fn is_ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-'
}

fn parse_u64_strict(s: &str, core: bool) -> Result<u64, SemVerError> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return Err(if core {
            SemVerError::InvalidCore
        } else {
            SemVerError::InvalidPreRelease
        });
    }
    if s.len() > 1 && s.starts_with('0') {
        return Err(SemVerError::LeadingZero);
    }
    s.parse::<u64>().map_err(|_| SemVerError::NumberOverflow)
}

pub fn parse_semver(input: &str) -> Result<SemVer, SemVerError> {
    if input.is_empty() {
        return Err(SemVerError::Empty);
    }
    let (without_build, build) = match input.split_once('+') {
        Some((left, right)) => {
            if right.is_empty() {
                return Err(SemVerError::EmptyBuild);
            }
            let mut parts = Vec::new();
            for part in right.split('.') {
                if part.is_empty() || !part.bytes().all(is_ident_byte) {
                    return Err(SemVerError::InvalidBuild);
                }
                parts.push(part.to_string());
            }
            (left, parts)
        }
        None => (input, Vec::new()),
    };

    let (core, pre) = match without_build.split_once('-') {
        Some((left, right)) => {
            if right.is_empty() {
                return Err(SemVerError::EmptyPreRelease);
            }
            let mut parts = Vec::new();
            for part in right.split('.') {
                if part.is_empty() || !part.bytes().all(is_ident_byte) {
                    return Err(SemVerError::InvalidPreRelease);
                }
                if part.bytes().all(|b| b.is_ascii_digit()) {
                    parts.push(PreId::Numeric(parse_u64_strict(part, false)?));
                } else {
                    parts.push(PreId::AlphaNumeric(part.to_string()));
                }
            }
            (left, parts)
        }
        None => (without_build, Vec::new()),
    };

    let mut nums = core.split('.');
    let major_s = nums.next().ok_or(SemVerError::InvalidCore)?;
    let minor_s = nums.next().ok_or(SemVerError::InvalidCore)?;
    let patch_s = nums.next().ok_or(SemVerError::InvalidCore)?;
    if nums.next().is_some() {
        return Err(SemVerError::InvalidCore);
    }

    Ok(SemVer {
        major: parse_u64_strict(major_s, true)?,
        minor: parse_u64_strict(minor_s, true)?,
        patch: parse_u64_strict(patch_s, true)?,
        pre,
        build,
    })
}

impl fmt::Display for SemVer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)?;
        if !self.pre.is_empty() {
            f.write_str("-")?;
            for (idx, p) in self.pre.iter().enumerate() {
                if idx > 0 {
                    f.write_str(".")?;
                }
                match p {
                    PreId::Numeric(n) => write!(f, "{n}")?,
                    PreId::AlphaNumeric(s) => f.write_str(s)?,
                }
            }
        }
        if !self.build.is_empty() {
            write!(f, "+{}", self.build.join("."))?;
        }
        Ok(())
    }
}

pub fn compare_semver(a: &SemVer, b: &SemVer) -> Ordering {
    let core_ord = (a.major, a.minor, a.patch).cmp(&(b.major, b.minor, b.patch));
    if core_ord != Ordering::Equal {
        return core_ord;
    }
    match (a.pre.is_empty(), b.pre.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => {
            for (pa, pb) in a.pre.iter().zip(b.pre.iter()) {
                let ord = match (pa, pb) {
                    (PreId::Numeric(na), PreId::Numeric(nb)) => na.cmp(nb),
                    (PreId::Numeric(_), PreId::AlphaNumeric(_)) => Ordering::Less,
                    (PreId::AlphaNumeric(_), PreId::Numeric(_)) => Ordering::Greater,
                    (PreId::AlphaNumeric(sa), PreId::AlphaNumeric(sb)) => {
                        sa.as_bytes().cmp(sb.as_bytes())
                    }
                };
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            a.pre.len().cmp(&b.pre.len())
        }
    }
}

fn parse_comparator(token: &str) -> Result<Comparator, SemVerError> {
    let (op, rest) = if let Some(r) = token.strip_prefix(">=") {
        (RangeOp::Gte, r)
    } else if let Some(r) = token.strip_prefix("<=") {
        (RangeOp::Lte, r)
    } else if let Some(r) = token.strip_prefix('>') {
        (RangeOp::Gt, r)
    } else if let Some(r) = token.strip_prefix('<') {
        (RangeOp::Lt, r)
    } else if let Some(r) = token.strip_prefix('^') {
        (RangeOp::Caret, r)
    } else if let Some(r) = token.strip_prefix('~') {
        (RangeOp::Tilde, r)
    } else if let Some(r) = token.strip_prefix('=') {
        (RangeOp::Exact, r)
    } else {
        (RangeOp::Exact, token)
    };
    let version = parse_semver(rest.trim())?;
    Ok(Comparator { op, version })
}

pub fn parse_req(input: &str) -> Result<VersionReq, SemVerError> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(SemVerError::InvalidRange);
    }
    let mut groups = Vec::new();
    for raw_group in trimmed.split("||") {
        let g = raw_group.trim();
        if g.is_empty() {
            return Err(SemVerError::InvalidRange);
        }
        let mut comps = Vec::new();
        for part in g.split(',') {
            let p = part.trim();
            if p.is_empty() {
                return Err(SemVerError::InvalidRange);
            }
            comps.push(parse_comparator(p)?);
        }
        groups.push(comps);
    }
    Ok(VersionReq { groups })
}

fn matches_comparator(v: &SemVer, c: &Comparator) -> bool {
    match c.op {
        RangeOp::Exact => compare_semver(v, &c.version) == Ordering::Equal,
        RangeOp::Gt => compare_semver(v, &c.version) == Ordering::Greater,
        RangeOp::Gte => compare_semver(v, &c.version) != Ordering::Less,
        RangeOp::Lt => compare_semver(v, &c.version) == Ordering::Less,
        RangeOp::Lte => compare_semver(v, &c.version) != Ordering::Greater,
        RangeOp::Caret => {
            if compare_semver(v, &c.version) == Ordering::Less {
                return false;
            }
            let (umaj, umin, upat) = if c.version.major > 0 {
                match c.version.major.checked_add(1) {
                    Some(m) => (m, 0, 0),
                    None => return true,
                }
            } else if c.version.minor > 0 {
                match c.version.minor.checked_add(1) {
                    Some(m) => (0, m, 0),
                    None => (1, 0, 0),
                }
            } else {
                match c.version.patch.checked_add(1) {
                    Some(p) => (0, 0, p),
                    None => (0, 1, 0),
                }
            };
            (v.major, v.minor, v.patch) < (umaj, umin, upat)
        }
        RangeOp::Tilde => {
            if compare_semver(v, &c.version) == Ordering::Less {
                return false;
            }
            match c.version.minor.checked_add(1) {
                Some(next_min) => (v.major, v.minor, v.patch) < (c.version.major, next_min, 0),
                None => match c.version.major.checked_add(1) {
                    Some(next_maj) => (v.major, v.minor, v.patch) < (next_maj, 0, 0),
                    None => true,
                },
            }
        }
    }
}

pub fn matches_req(version: &SemVer, req: &VersionReq) -> bool {
    req.groups.iter().any(|group| {
        if !version.pre.is_empty() {
            let allows_pre = group.iter().any(|c| {
                !c.version.pre.is_empty()
                    && c.version.major == version.major
                    && c.version.minor == version.minor
                    && c.version.patch == version.patch
            });
            if !allows_pre {
                return false;
            }
        }
        group.iter().all(|c| matches_comparator(version, c))
    })
}
