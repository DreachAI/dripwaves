#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DiffLine {
    Context(String),
    Delete(String),
    Insert(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hunk {
    pub old_start: usize, // 1-based (or 0 when old_count == 0 at BOF)
    pub old_count: usize,
    pub new_start: usize, // 1-based (or 0 when new_count == 0 at BOF)
    pub new_count: usize,
    pub lines: Vec<DiffLine>,
    pub old_no_newline: bool,
    pub new_no_newline: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnifiedDiff {
    pub hunks: Vec<Hunk>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PatchErrorCode {
    InvalidHeader,
    InvalidLinePrefix,
    LineCountMismatch,
    HunkOutOfOrder,
    ContextMismatch,
    UnexpectedEof,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PatchError {
    pub code: PatchErrorCode,
    pub hunk_index: usize,
    pub line: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EditOp {
    Equal(usize, usize),  // (old_idx, new_idx)
    Delete(usize, usize), // (old_idx, new_idx)
    Insert(usize, usize), // (old_idx, new_idx)
}

fn split_lines_exact(text: &str) -> (Vec<String>, bool) {
    if text.is_empty() {
        return (Vec::new(), false);
    }
    let trailing = text.ends_with('\n');
    let body = if trailing {
        &text[..text.len() - 1]
    } else {
        text
    };
    let lines = body.split('\n').map(|s| s.to_string()).collect();
    (lines, trailing)
}

fn join_lines_exact(lines: &[String], trailing: bool) -> String {
    if lines.is_empty() {
        return String::new();
    }
    let mut out = lines.join("\n");
    if trailing {
        out.push('\n');
    }
    out
}

/// Myers O(ND) shortest edit script with deterministic preference for deletions before insertions.
fn myers_ops(old_lines: &[String], new_lines: &[String]) -> Vec<EditOp> {
    let n = old_lines.len() as isize;
    let m = new_lines.len() as isize;
    let max_d = (n + m) as usize;
    let offset = max_d as isize;
    let mut v = vec![0isize; 2 * max_d + 1];
    let mut trace: Vec<Vec<isize>> = Vec::new();

    'outer: for d in 0..=max_d {
        trace.push(v.clone());
        let d_i = d as isize;
        let mut k = -d_i;
        while k <= d_i {
            let idx = (k + offset) as usize;
            let mut x = if k == -d_i || (k != d_i && v[idx - 1] < v[idx + 1]) {
                v[idx + 1]
            } else {
                v[idx - 1] + 1
            };
            let mut y = x - k;
            while x < n && y < m && old_lines[x as usize] == new_lines[y as usize] {
                x += 1;
                y += 1;
            }
            v[idx] = x;
            if x >= n && y >= m {
                break 'outer;
            }
            k += 2;
        }
    }

    let mut ops = Vec::new();
    let mut x = n;
    let mut y = m;
    for d in (1..trace.len()).rev() {
        let prev_v = &trace[d];
        let d_i = d as isize;
        let k = x - y;
        let idx = (k + offset) as usize;
        let prev_k = if k == -d_i || (k != d_i && prev_v[idx - 1] < prev_v[idx + 1]) {
            k + 1
        } else {
            k - 1
        };
        let prev_x = prev_v[(prev_k + offset) as usize];
        let prev_y = prev_x - prev_k;

        while x > prev_x && y > prev_y {
            x -= 1;
            y -= 1;
            ops.push(EditOp::Equal(x as usize, y as usize));
        }
        if x == prev_x {
            y -= 1;
            ops.push(EditOp::Insert(x as usize, y as usize));
        } else {
            x -= 1;
            ops.push(EditOp::Delete(x as usize, y as usize));
        }
    }
    while x > 0 && y > 0 {
        x -= 1;
        y -= 1;
        ops.push(EditOp::Equal(x as usize, y as usize));
    }
    ops.reverse();
    ops
}

pub fn diff_lines(old_text: &str, new_text: &str, context_lines: usize) -> UnifiedDiff {
    let (old_lines, old_trailing) = split_lines_exact(old_text);
    let (new_lines, new_trailing) = split_lines_exact(new_text);

    if old_lines == new_lines && old_trailing == new_trailing {
        return UnifiedDiff { hunks: Vec::new() };
    }

    let mut ops = myers_ops(&old_lines, &new_lines);

    // If only the trailing newline on the last line changed, turn the final Equal into Delete+Insert.
    if old_trailing != new_trailing {
        if let Some(EditOp::Equal(oi, ni)) = ops.last().copied() {
            if oi + 1 == old_lines.len() && ni + 1 == new_lines.len() {
                ops.pop();
                ops.push(EditOp::Delete(oi, ni));
                ops.push(EditOp::Insert(oi + 1, ni));
            }
        }
    }

    let change_indices: Vec<usize> = ops
        .iter()
        .enumerate()
        .filter_map(|(i, op)| match op {
            EditOp::Equal(_, _) => None,
            _ => Some(i),
        })
        .collect();

    if change_indices.is_empty() {
        return UnifiedDiff { hunks: Vec::new() };
    }

    // Group changes whose surrounding context windows overlap or touch.
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    let mut grp_start = change_indices[0].saturating_sub(context_lines);
    let mut grp_end = (change_indices[0] + context_lines + 1).min(ops.len());
    for &ci in &change_indices[1..] {
        let next_start = ci.saturating_sub(context_lines);
        let next_end = (ci + context_lines + 1).min(ops.len());
        if next_start <= grp_end {
            grp_end = next_end;
        } else {
            ranges.push((grp_start, grp_end));
            grp_start = next_start;
            grp_end = next_end;
        }
    }
    ranges.push((grp_start, grp_end));

    let mut hunks = Vec::with_capacity(ranges.len());
    for (start, end) in ranges {
        let mut lines = Vec::new();
        let mut old_count = 0usize;
        let mut new_count = 0usize;
        let mut first_old: Option<usize> = None;
        let mut first_new: Option<usize> = None;
        let mut touches_old_eof = false;
        let mut touches_new_eof = false;

        for op in &ops[start..end] {
            match *op {
                EditOp::Equal(oi, ni) => {
                    if first_old.is_none() {
                        first_old = Some(oi);
                    }
                    if first_new.is_none() {
                        first_new = Some(ni);
                    }
                    lines.push(DiffLine::Context(old_lines[oi].clone()));
                    old_count += 1;
                    new_count += 1;
                    if oi + 1 == old_lines.len() {
                        touches_old_eof = true;
                    }
                    if ni + 1 == new_lines.len() {
                        touches_new_eof = true;
                    }
                }
                EditOp::Delete(oi, ni) => {
                    if first_old.is_none() {
                        first_old = Some(oi);
                    }
                    if first_new.is_none() {
                        first_new = Some(ni);
                    }
                    lines.push(DiffLine::Delete(old_lines[oi].clone()));
                    old_count += 1;
                    if oi + 1 == old_lines.len() {
                        touches_old_eof = true;
                    }
                }
                EditOp::Insert(oi, ni) => {
                    if first_old.is_none() {
                        first_old = Some(oi);
                    }
                    if first_new.is_none() {
                        first_new = Some(ni);
                    }
                    lines.push(DiffLine::Insert(new_lines[ni].clone()));
                    new_count += 1;
                    if ni + 1 == new_lines.len() {
                        touches_new_eof = true;
                    }
                }
            }
        }

        let fo = first_old.unwrap_or(0);
        let fn_ = first_new.unwrap_or(0);
        let old_start = if old_count == 0 { fo } else { fo + 1 };
        let new_start = if new_count == 0 { fn_ } else { fn_ + 1 };

        hunks.push(Hunk {
            old_start,
            old_count,
            new_start,
            new_count,
            lines,
            old_no_newline: touches_old_eof && !old_trailing && !old_lines.is_empty(),
            new_no_newline: touches_new_eof && !new_trailing && !new_lines.is_empty(),
        });
    }

    UnifiedDiff { hunks }
}

pub fn format_unified_diff(diff: &UnifiedDiff, old_label: &str, new_label: &str) -> String {
    if diff.hunks.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    out.push_str(&format!("--- {old_label}\n+++ {new_label}\n"));
    for hunk in &diff.hunks {
        out.push_str(&format!(
            "@@ -{},{} +{},{} @@\n",
            hunk.old_start, hunk.old_count, hunk.new_start, hunk.new_count
        ));
        let last_old_idx = hunk
            .lines
            .iter()
            .rposition(|l| matches!(l, DiffLine::Context(_) | DiffLine::Delete(_)));
        let last_new_idx = hunk
            .lines
            .iter()
            .rposition(|l| matches!(l, DiffLine::Context(_) | DiffLine::Insert(_)));

        for (idx, line) in hunk.lines.iter().enumerate() {
            match line {
                DiffLine::Context(s) => out.push_str(&format!(" {s}\n")),
                DiffLine::Delete(s) => out.push_str(&format!("-{s}\n")),
                DiffLine::Insert(s) => out.push_str(&format!("+{s}\n")),
            }
            if hunk.old_no_newline && Some(idx) == last_old_idx && Some(idx) != last_new_idx {
                out.push_str("\\ No newline at end of file\n");
            }
            if hunk.new_no_newline && Some(idx) == last_new_idx && Some(idx) != last_old_idx {
                out.push_str("\\ No newline at end of file\n");
            }
            if hunk.old_no_newline
                && hunk.new_no_newline
                && Some(idx) == last_old_idx
                && Some(idx) == last_new_idx
            {
                out.push_str("\\ No newline at end of file\n");
            }
        }
    }
    out
}

fn parse_range(token: &str, prefix: char) -> Option<(usize, usize)> {
    let rest = token.strip_prefix(prefix)?;
    match rest.split_once(',') {
        Some((s, c)) => Some((s.parse::<usize>().ok()?, c.parse::<usize>().ok()?)),
        None => Some((rest.parse::<usize>().ok()?, 1)),
    }
}

pub fn parse_unified_diff(patch: &str) -> Result<UnifiedDiff, PatchError> {
    if patch.trim().is_empty() {
        return Ok(UnifiedDiff { hunks: Vec::new() });
    }
    let raw_lines: Vec<&str> = patch.lines().collect();
    let mut i = 0usize;
    let mut hunks = Vec::new();

    if i < raw_lines.len() && raw_lines[i].starts_with("--- ") {
        i += 1;
        if i >= raw_lines.len() || !raw_lines[i].starts_with("+++ ") {
            return Err(PatchError {
                code: PatchErrorCode::InvalidHeader,
                hunk_index: 0,
                line: i + 1,
            });
        }
        i += 1;
    }

    while i < raw_lines.len() {
        let header = raw_lines[i];
        let hunk_index = hunks.len();
        let header_line = i + 1;
        if !header.starts_with("@@ ") {
            return Err(PatchError {
                code: PatchErrorCode::InvalidHeader,
                hunk_index,
                line: header_line,
            });
        }
        let after_open = &header[3..];
        let Some((spec, _)) = after_open.split_once(" @@") else {
            return Err(PatchError {
                code: PatchErrorCode::InvalidHeader,
                hunk_index,
                line: header_line,
            });
        };
        let parts: Vec<&str> = spec.split_whitespace().collect();
        if parts.len() != 2 {
            return Err(PatchError {
                code: PatchErrorCode::InvalidHeader,
                hunk_index,
                line: header_line,
            });
        }
        let (old_start, old_count) = parse_range(parts[0], '-').ok_or(PatchError {
            code: PatchErrorCode::InvalidHeader,
            hunk_index,
            line: header_line,
        })?;
        let (new_start, new_count) = parse_range(parts[1], '+').ok_or(PatchError {
            code: PatchErrorCode::InvalidHeader,
            hunk_index,
            line: header_line,
        })?;
        i += 1;

        let mut lines = Vec::new();
        let mut seen_old = 0usize;
        let mut seen_new = 0usize;
        let mut old_no_newline = false;
        let mut new_no_newline = false;

        while i < raw_lines.len() && !raw_lines[i].starts_with("@@ ") {
            let line = raw_lines[i];
            if line == "\\ No newline at end of file" {
                match lines.last() {
                    Some(DiffLine::Delete(_)) => old_no_newline = true,
                    Some(DiffLine::Insert(_)) => new_no_newline = true,
                    Some(DiffLine::Context(_)) => {
                        old_no_newline = true;
                        new_no_newline = true;
                    }
                    None => {
                        return Err(PatchError {
                            code: PatchErrorCode::InvalidLinePrefix,
                            hunk_index,
                            line: i + 1,
                        });
                    }
                }
                i += 1;
                continue;
            }
            if let Some(rest) = line.strip_prefix(' ') {
                lines.push(DiffLine::Context(rest.to_string()));
                seen_old += 1;
                seen_new += 1;
            } else if let Some(rest) = line.strip_prefix('-') {
                lines.push(DiffLine::Delete(rest.to_string()));
                seen_old += 1;
            } else if let Some(rest) = line.strip_prefix('+') {
                lines.push(DiffLine::Insert(rest.to_string()));
                seen_new += 1;
            } else {
                return Err(PatchError {
                    code: PatchErrorCode::InvalidLinePrefix,
                    hunk_index,
                    line: i + 1,
                });
            }
            i += 1;
        }

        if seen_old != old_count || seen_new != new_count {
            return Err(PatchError {
                code: PatchErrorCode::LineCountMismatch,
                hunk_index,
                line: header_line,
            });
        }

        hunks.push(Hunk {
            old_start,
            old_count,
            new_start,
            new_count,
            lines,
            old_no_newline,
            new_no_newline,
        });
    }

    Ok(UnifiedDiff { hunks })
}

pub fn apply_unified_diff(original: &str, diff: &UnifiedDiff) -> Result<String, PatchError> {
    if diff.hunks.is_empty() {
        return Ok(original.to_string());
    }
    let (old_lines, old_trailing) = split_lines_exact(original);
    let mut out_lines: Vec<String> = Vec::new();
    let mut cursor = 0usize; // 0-based index in old_lines
    let mut out_trailing = if old_lines.is_empty() {
        true
    } else {
        old_trailing
    };

    for (hunk_index, hunk) in diff.hunks.iter().enumerate() {
        let target_start = if hunk.old_count == 0 {
            hunk.old_start
        } else {
            if hunk.old_start == 0 {
                return Err(PatchError {
                    code: PatchErrorCode::InvalidHeader,
                    hunk_index,
                    line: 0,
                });
            }
            hunk.old_start - 1
        };

        if target_start < cursor {
            return Err(PatchError {
                code: PatchErrorCode::HunkOutOfOrder,
                hunk_index,
                line: target_start + 1,
            });
        }
        if target_start > old_lines.len() {
            return Err(PatchError {
                code: PatchErrorCode::UnexpectedEof,
                hunk_index,
                line: target_start + 1,
            });
        }

        out_lines.extend_from_slice(&old_lines[cursor..target_start]);
        let mut old_pos = target_start;

        for dl in &hunk.lines {
            match dl {
                DiffLine::Context(expected) => {
                    if old_pos >= old_lines.len() {
                        return Err(PatchError {
                            code: PatchErrorCode::UnexpectedEof,
                            hunk_index,
                            line: old_pos + 1,
                        });
                    }
                    if &old_lines[old_pos] != expected {
                        return Err(PatchError {
                            code: PatchErrorCode::ContextMismatch,
                            hunk_index,
                            line: old_pos + 1,
                        });
                    }
                    out_lines.push(expected.clone());
                    old_pos += 1;
                }
                DiffLine::Delete(expected) => {
                    if old_pos >= old_lines.len() {
                        return Err(PatchError {
                            code: PatchErrorCode::UnexpectedEof,
                            hunk_index,
                            line: old_pos + 1,
                        });
                    }
                    if &old_lines[old_pos] != expected {
                        return Err(PatchError {
                            code: PatchErrorCode::ContextMismatch,
                            hunk_index,
                            line: old_pos + 1,
                        });
                    }
                    old_pos += 1;
                }
                DiffLine::Insert(added) => {
                    out_lines.push(added.clone());
                }
            }
        }

        if old_pos == old_lines.len() {
            if hunk.old_no_newline && old_trailing {
                return Err(PatchError {
                    code: PatchErrorCode::ContextMismatch,
                    hunk_index,
                    line: old_lines.len(),
                });
            }
            if hunk.new_no_newline {
                out_trailing = false;
            } else if hunk.new_count > 0 {
                out_trailing = true;
            }
        }

        cursor = old_pos;
    }

    if cursor < old_lines.len() {
        out_lines.extend_from_slice(&old_lines[cursor..]);
        out_trailing = old_trailing;
    }

    if out_lines.is_empty() {
        Ok(String::new())
    } else {
        Ok(join_lines_exact(&out_lines, out_trailing))
    }
}
