#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GlobError {
    EmptyPattern,
    UnclosedCharClass,
    EmptyCharClass,
    InvalidRange,
    TrailingEscape,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Token {
    Literal(char),
    AnyChar,
    Star,
    DoubleStar,
    DoubleStarSlash,
    CharClass {
        negated: bool,
        ranges: Vec<(char, char)>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GlobPattern {
    pub raw: String,
    pub negated: bool,
    pub dir_only: bool,
    pub anchored: bool,
    pub tokens: Vec<Token>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IgnoreRules {
    pub rules: Vec<GlobPattern>,
}

fn ends_with_unescaped_slash(chars: &[char]) -> bool {
    if chars.last() != Some(&'/') {
        return false;
    }
    let mut backslashes = 0usize;
    let mut i = chars.len() - 1;
    while i > 0 {
        i -= 1;
        if chars[i] == '\\' {
            backslashes += 1;
        } else {
            break;
        }
    }
    backslashes % 2 == 0
}

fn contains_unescaped_slash(chars: &[char]) -> bool {
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\\' {
            i += 2;
            continue;
        }
        if chars[i] == '/' {
            return true;
        }
        i += 1;
    }
    false
}

pub fn compile_pattern(raw: &str) -> Result<GlobPattern, GlobError> {
    if raw.is_empty() {
        return Err(GlobError::EmptyPattern);
    }
    let mut chars: Vec<char> = raw.chars().collect();
    let mut negated = false;
    if chars[0] == '!' {
        negated = true;
        chars.remove(0);
    }
    if chars.is_empty() {
        return Err(GlobError::EmptyPattern);
    }

    let mut dir_only = false;
    if ends_with_unescaped_slash(&chars) {
        dir_only = true;
        chars.pop();
    }
    if chars.is_empty() {
        return Err(GlobError::EmptyPattern);
    }

    let anchored = contains_unescaped_slash(&chars);
    if chars[0] == '/' {
        chars.remove(0);
    }
    if chars.is_empty() {
        return Err(GlobError::EmptyPattern);
    }

    let mut tokens = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '\\' => {
                if i + 1 >= chars.len() {
                    return Err(GlobError::TrailingEscape);
                }
                tokens.push(Token::Literal(chars[i + 1]));
                i += 2;
            }
            '?' => {
                tokens.push(Token::AnyChar);
                i += 1;
            }
            '*' => {
                if i + 1 < chars.len() && chars[i + 1] == '*' {
                    while i + 1 < chars.len() && chars[i + 1] == '*' {
                        i += 1;
                    }
                    if i + 1 < chars.len() && chars[i + 1] == '/' {
                        tokens.push(Token::DoubleStarSlash);
                        i += 2;
                    } else {
                        tokens.push(Token::DoubleStar);
                        i += 1;
                    }
                } else {
                    tokens.push(Token::Star);
                    i += 1;
                }
            }
            '[' => {
                i += 1;
                if i >= chars.len() {
                    return Err(GlobError::UnclosedCharClass);
                }
                let mut cls_negated = false;
                if chars[i] == '!' || chars[i] == '^' {
                    cls_negated = true;
                    i += 1;
                }
                let mut ranges = Vec::new();
                let mut closed = false;
                while i < chars.len() {
                    if chars[i] == ']' {
                        closed = true;
                        i += 1;
                        break;
                    }
                    let start = if chars[i] == '\\' {
                        if i + 1 >= chars.len() {
                            return Err(GlobError::TrailingEscape);
                        }
                        let c = chars[i + 1];
                        i += 2;
                        c
                    } else {
                        let c = chars[i];
                        i += 1;
                        c
                    };
                    if i + 1 < chars.len() && chars[i] == '-' && chars[i + 1] != ']' {
                        i += 1;
                        let end = if chars[i] == '\\' {
                            if i + 1 >= chars.len() {
                                return Err(GlobError::TrailingEscape);
                            }
                            let c = chars[i + 1];
                            i += 2;
                            c
                        } else {
                            let c = chars[i];
                            i += 1;
                            c
                        };
                        if start > end {
                            return Err(GlobError::InvalidRange);
                        }
                        ranges.push((start, end));
                    } else {
                        ranges.push((start, start));
                    }
                }
                if !closed {
                    return Err(GlobError::UnclosedCharClass);
                }
                if ranges.is_empty() {
                    return Err(GlobError::EmptyCharClass);
                }
                tokens.push(Token::CharClass {
                    negated: cls_negated,
                    ranges,
                });
            }
            ch => {
                tokens.push(Token::Literal(ch));
                i += 1;
            }
        }
    }

    Ok(GlobPattern {
        raw: raw.to_string(),
        negated,
        dir_only,
        anchored,
        tokens,
    })
}

fn match_tokens(tokens: &[Token], text: &[char]) -> bool {
    let m = tokens.len();
    let n = text.len();
    let mut next_slash: Vec<Option<usize>> = vec![None; n + 1];
    let mut last_slash: Option<usize> = None;
    for i in (0..n).rev() {
        if text[i] == '/' {
            last_slash = Some(i);
        }
        next_slash[i] = last_slash;
    }

    let mut dp = vec![vec![false; n + 1]; m + 1];
    dp[m][n] = true;

    for ti in (0..m).rev() {
        for si in (0..=n).rev() {
            dp[ti][si] = match &tokens[ti] {
                Token::Literal(c) => si < n && text[si] == *c && dp[ti + 1][si + 1],
                Token::AnyChar => si < n && text[si] != '/' && dp[ti + 1][si + 1],
                Token::Star => {
                    dp[ti + 1][si] || (si < n && text[si] != '/' && dp[ti][si + 1])
                }
                Token::DoubleStar => dp[ti + 1][si] || (si < n && dp[ti][si + 1]),
                Token::DoubleStarSlash => {
                    // Matches zero directories, or one-or-more complete segments ending in '/'.
                    dp[ti + 1][si]
                        || match next_slash[si] {
                            Some(slash_idx) => dp[ti][slash_idx + 1],
                            None => false,
                        }
                }
                Token::CharClass { negated, ranges } => {
                    if si >= n || text[si] == '/' {
                        false
                    } else {
                        let ch = text[si];
                        let in_range = ranges.iter().any(|&(a, b)| ch >= a && ch <= b);
                        let ok = if *negated { !in_range } else { in_range };
                        ok && dp[ti + 1][si + 1]
                    }
                }
            };
        }
    }
    dp[0][0]
}

fn normalize_path(path: &str) -> &str {
    let trimmed = path.trim_start_matches('/');
    trimmed.trim_end_matches('/')
}

pub fn match_glob(pattern: &GlobPattern, path: &str, is_dir: bool) -> bool {
    if pattern.dir_only && !is_dir {
        return false;
    }
    let norm = normalize_path(path);
    if norm.is_empty() {
        return false;
    }
    let full_chars: Vec<char> = norm.chars().collect();
    if pattern.anchored {
        match_tokens(&pattern.tokens, &full_chars)
    } else {
        if match_tokens(&pattern.tokens, &full_chars) {
            return true;
        }
        let base = norm.rsplit('/').next().unwrap_or(norm);
        let base_chars: Vec<char> = base.chars().collect();
        match_tokens(&pattern.tokens, &base_chars)
    }
}

fn strip_unescaped_trailing_spaces(line: &str) -> String {
    let chars: Vec<char> = line.chars().collect();
    let mut end = chars.len();
    while end > 0 && chars[end - 1] == ' ' {
        let mut bs = 0usize;
        let mut idx = end - 1;
        while idx > 0 {
            idx -= 1;
            if chars[idx] == '\\' {
                bs += 1;
            } else {
                break;
            }
        }
        if bs % 2 == 1 {
            break;
        }
        end -= 1;
    }
    chars[..end].iter().collect()
}

pub fn parse_ignore_rules(source: &str) -> Result<IgnoreRules, GlobError> {
    let mut rules = Vec::new();
    for raw_line in source.lines() {
        let stripped = strip_unescaped_trailing_spaces(raw_line.trim_end_matches('\r'));
        if stripped.is_empty() || stripped.starts_with('#') {
            continue;
        }
        rules.push(compile_pattern(&stripped)?);
    }
    Ok(IgnoreRules { rules })
}

pub fn is_ignored(rules: &IgnoreRules, path: &str, is_dir: bool) -> bool {
    let mut ignored = false;
    for rule in &rules.rules {
        if match_glob(rule, path, is_dir) {
            ignored = !rule.negated;
        }
    }
    ignored
}
