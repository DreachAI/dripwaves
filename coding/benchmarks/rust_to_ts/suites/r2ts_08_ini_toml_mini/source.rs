use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TomlValue {
    Str(String),
    Int(i64),
    Bool(bool),
    Array(Vec<TomlValue>),
    Table(BTreeMap<String, TomlValue>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TomlErrorCode {
    DuplicateKey,
    DuplicateTable,
    TypeConflict,
    UnterminatedString,
    InvalidEscape,
    InvalidNumber,
    NumberOverflow,
    UnexpectedToken,
    InvalidKey,
    TrailingCommaInInlineTable,
    NewlineInInlineTable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TomlError {
    pub code: TomlErrorCode,
    pub line: usize,
}

#[derive(Debug, Clone)]
struct TableNode {
    entries: BTreeMap<String, NodeValue>,
    explicit: bool,
    inline: bool,
}

#[derive(Debug, Clone)]
enum NodeValue {
    Str(String),
    Int(i64),
    Bool(bool),
    Array(Vec<TomlValue>),
    Table(TableNode),
}

impl TableNode {
    fn new(explicit: bool, inline: bool) -> Self {
        Self {
            entries: BTreeMap::new(),
            explicit,
            inline,
        }
    }

    fn into_toml(self) -> BTreeMap<String, TomlValue> {
        let mut out = BTreeMap::new();
        for (k, v) in self.entries {
            let tv = match v {
                NodeValue::Str(s) => TomlValue::Str(s),
                NodeValue::Int(i) => TomlValue::Int(i),
                NodeValue::Bool(b) => TomlValue::Bool(b),
                NodeValue::Array(a) => TomlValue::Array(a),
                NodeValue::Table(t) => TomlValue::Table(t.into_toml()),
            };
            out.insert(k, tv);
        }
        out
    }
}

struct Parser<'a> {
    src: &'a [u8],
    pos: usize,
    line: usize,
}

impl<'a> Parser<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            src: input.as_bytes(),
            pos: 0,
            line: 1,
        }
    }

    fn err(&self, code: TomlErrorCode) -> TomlError {
        TomlError {
            code,
            line: self.line,
        }
    }

    fn peek(&self) -> Option<u8> {
        self.src.get(self.pos).copied()
    }

    fn advance(&mut self) -> Option<u8> {
        let b = self.peek()?;
        self.pos += 1;
        if b == b'\n' {
            self.line += 1;
        }
        Some(b)
    }

    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t')) {
            self.pos += 1;
        }
    }

    fn skip_ws_and_comments(&mut self, allow_newlines: bool) {
        loop {
            while matches!(self.peek(), Some(b' ' | b'\t')) {
                self.pos += 1;
            }
            if self.peek() == Some(b'#') {
                while let Some(b) = self.peek() {
                    if b == b'\n' {
                        break;
                    }
                    self.pos += 1;
                }
            }
            if allow_newlines {
                if self.peek() == Some(b'\r') {
                    self.pos += 1;
                    if self.peek() == Some(b'\n') {
                        self.advance();
                    }
                    continue;
                }
                if self.peek() == Some(b'\n') {
                    self.advance();
                    continue;
                }
            }
            break;
        }
    }

    fn expect_eol_or_eof(&mut self) -> Result<(), TomlError> {
        self.skip_ws();
        if self.peek() == Some(b'#') {
            while let Some(b) = self.peek() {
                if b == b'\n' {
                    break;
                }
                self.pos += 1;
            }
        }
        match self.peek() {
            None => Ok(()),
            Some(b'\n') => {
                self.advance();
                Ok(())
            }
            Some(b'\r') => {
                self.pos += 1;
                if self.peek() == Some(b'\n') {
                    self.advance();
                }
                Ok(())
            }
            Some(_) => Err(self.err(TomlErrorCode::UnexpectedToken)),
        }
    }

    fn parse_basic_string(&mut self) -> Result<String, TomlError> {
        let start_line = self.line;
        self.pos += 1; // opening '"'
        let mut out = String::new();
        while let Some(b) = self.peek() {
            if b == b'"' {
                self.pos += 1;
                return Ok(out);
            }
            if b == b'\n' || b == b'\r' {
                return Err(TomlError {
                    code: TomlErrorCode::UnterminatedString,
                    line: start_line,
                });
            }
            if b == b'\\' {
                self.pos += 1;
                let esc = self.peek().ok_or(TomlError {
                    code: TomlErrorCode::UnterminatedString,
                    line: start_line,
                })?;
                self.pos += 1;
                match esc {
                    b'b' => out.push('\u{0008}'),
                    b't' => out.push('\t'),
                    b'n' => out.push('\n'),
                    b'f' => out.push('\u{000C}'),
                    b'r' => out.push('\r'),
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'u' => {
                        if self.pos + 4 > self.src.len() {
                            return Err(self.err(TomlErrorCode::InvalidEscape));
                        }
                        let hex = std::str::from_utf8(&self.src[self.pos..self.pos + 4])
                            .map_err(|_| self.err(TomlErrorCode::InvalidEscape))?;
                        let cp = u32::from_str_radix(hex, 16)
                            .map_err(|_| self.err(TomlErrorCode::InvalidEscape))?;
                        let ch = char::from_u32(cp)
                            .ok_or_else(|| self.err(TomlErrorCode::InvalidEscape))?;
                        out.push(ch);
                        self.pos += 4;
                    }
                    _ => return Err(self.err(TomlErrorCode::InvalidEscape)),
                }
            } else {
                let s = std::str::from_utf8(&self.src[self.pos..])
                    .map_err(|_| self.err(TomlErrorCode::UnexpectedToken))?;
                let ch = s.chars().next().unwrap();
                out.push(ch);
                self.pos += ch.len_utf8();
            }
        }
        Err(TomlError {
            code: TomlErrorCode::UnterminatedString,
            line: start_line,
        })
    }

    fn parse_literal_string(&mut self) -> Result<String, TomlError> {
        let start_line = self.line;
        self.pos += 1; // opening '\''
        let start = self.pos;
        while let Some(b) = self.peek() {
            if b == b'\'' {
                let s = std::str::from_utf8(&self.src[start..self.pos])
                    .map_err(|_| self.err(TomlErrorCode::UnexpectedToken))?;
                self.pos += 1;
                return Ok(s.to_string());
            }
            if b == b'\n' || b == b'\r' {
                return Err(TomlError {
                    code: TomlErrorCode::UnterminatedString,
                    line: start_line,
                });
            }
            self.pos += 1;
        }
        Err(TomlError {
            code: TomlErrorCode::UnterminatedString,
            line: start_line,
        })
    }

    fn parse_key_segment(&mut self) -> Result<String, TomlError> {
        self.skip_ws();
        match self.peek() {
            Some(b'"') => self.parse_basic_string(),
            Some(b'\'') => self.parse_literal_string(),
            Some(b) if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' => {
                let start = self.pos;
                while let Some(c) = self.peek() {
                    if c.is_ascii_alphanumeric() || c == b'_' || c == b'-' {
                        self.pos += 1;
                    } else {
                        break;
                    }
                }
                Ok(std::str::from_utf8(&self.src[start..self.pos])
                    .unwrap()
                    .to_string())
            }
            _ => Err(self.err(TomlErrorCode::InvalidKey)),
        }
    }

    fn parse_key_path(&mut self) -> Result<Vec<String>, TomlError> {
        let mut path = vec![self.parse_key_segment()?];
        loop {
            self.skip_ws();
            if self.peek() == Some(b'.') {
                self.pos += 1;
                path.push(self.parse_key_segment()?);
            } else {
                break;
            }
        }
        Ok(path)
    }

    fn parse_value(&mut self) -> Result<NodeValue, TomlError> {
        self.skip_ws();
        match self.peek() {
            Some(b'"') => Ok(NodeValue::Str(self.parse_basic_string()?)),
            Some(b'\'') => Ok(NodeValue::Str(self.parse_literal_string()?)),
            Some(b'[') => Ok(NodeValue::Array(self.parse_array()?)),
            Some(b'{') => Ok(NodeValue::Table(self.parse_inline_table()?)),
            Some(b't') if self.src[self.pos..].starts_with(b"true") => {
                self.pos += 4;
                Ok(NodeValue::Bool(true))
            }
            Some(b'f') if self.src[self.pos..].starts_with(b"false") => {
                self.pos += 5;
                Ok(NodeValue::Bool(false))
            }
            Some(b'+' | b'-' | b'0'..=b'9') => Ok(NodeValue::Int(self.parse_int()?)),
            _ => Err(self.err(TomlErrorCode::UnexpectedToken)),
        }
    }

    fn parse_int(&mut self) -> Result<i64, TomlError> {
        let start = self.pos;
        while let Some(b) = self.peek() {
            if b.is_ascii_alphanumeric() || b == b'_' || b == b'+' || b == b'-' {
                self.pos += 1;
            } else {
                break;
            }
        }
        let raw = std::str::from_utf8(&self.src[start..self.pos])
            .map_err(|_| self.err(TomlErrorCode::InvalidNumber))?;
        if raw.is_empty() {
            return Err(self.err(TomlErrorCode::InvalidNumber));
        }

        if let Some(hex) = raw.strip_prefix("0x") {
            if hex.is_empty() || hex.starts_with('_') || hex.ends_with('_') || hex.contains("__") {
                return Err(self.err(TomlErrorCode::InvalidNumber));
            }
            let cleaned: String = hex.chars().filter(|&c| c != '_').collect();
            if cleaned.is_empty() || !cleaned.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(self.err(TomlErrorCode::InvalidNumber));
            }
            return i64::from_str_radix(&cleaned, 16)
                .map_err(|_| self.err(TomlErrorCode::NumberOverflow));
        }

        let (sign, digits) = if let Some(rest) = raw.strip_prefix('+') {
            (1i128, rest)
        } else if let Some(rest) = raw.strip_prefix('-') {
            (-1i128, rest)
        } else {
            (1i128, raw)
        };

        if digits.is_empty()
            || digits.starts_with('_')
            || digits.ends_with('_')
            || digits.contains("__")
        {
            return Err(self.err(TomlErrorCode::InvalidNumber));
        }
        let cleaned: String = digits.chars().filter(|&c| c != '_').collect();
        if cleaned.is_empty() || !cleaned.bytes().all(|b| b.is_ascii_digit()) {
            return Err(self.err(TomlErrorCode::InvalidNumber));
        }
        if cleaned.len() > 1 && cleaned.starts_with('0') {
            return Err(self.err(TomlErrorCode::InvalidNumber));
        }
        let abs = cleaned
            .parse::<u128>()
            .map_err(|_| self.err(TomlErrorCode::NumberOverflow))?;
        if sign < 0 {
            if abs == (i64::MAX as u128) + 1 {
                Ok(i64::MIN)
            } else if abs <= i64::MAX as u128 {
                Ok(-(abs as i64))
            } else {
                Err(self.err(TomlErrorCode::NumberOverflow))
            }
        } else {
            i64::try_from(abs).map_err(|_| self.err(TomlErrorCode::NumberOverflow))
        }
    }

    fn parse_array(&mut self) -> Result<Vec<TomlValue>, TomlError> {
        self.pos += 1; // '['
        let mut items = Vec::new();
        loop {
            self.skip_ws_and_comments(true);
            if self.peek() == Some(b']') {
                self.pos += 1;
                return Ok(items);
            }
            let val = self.parse_value()?;
            let tv = match val {
                NodeValue::Str(s) => TomlValue::Str(s),
                NodeValue::Int(i) => TomlValue::Int(i),
                NodeValue::Bool(b) => TomlValue::Bool(b),
                NodeValue::Array(a) => TomlValue::Array(a),
                NodeValue::Table(t) => TomlValue::Table(t.into_toml()),
            };
            items.push(tv);
            self.skip_ws_and_comments(true);
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b']') => {
                    self.pos += 1;
                    return Ok(items);
                }
                _ => return Err(self.err(TomlErrorCode::UnexpectedToken)),
            }
        }
    }

    fn parse_inline_table(&mut self) -> Result<TableNode, TomlError> {
        self.pos += 1; // '{'
        let mut table = TableNode::new(true, true);
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(table);
        }
        loop {
            self.skip_ws();
            if matches!(self.peek(), Some(b'\n' | b'\r')) {
                return Err(self.err(TomlErrorCode::NewlineInInlineTable));
            }
            let path = self.parse_key_path()?;
            self.skip_ws();
            if self.peek() != Some(b'=') {
                return Err(self.err(TomlErrorCode::UnexpectedToken));
            }
            self.pos += 1;
            let value = self.parse_value()?;
            insert_path(&mut table, &path, value, self.line)?;
            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                    self.skip_ws();
                    if self.peek() == Some(b'}') {
                        return Err(self.err(TomlErrorCode::TrailingCommaInInlineTable));
                    }
                    if matches!(self.peek(), Some(b'\n' | b'\r')) {
                        return Err(self.err(TomlErrorCode::NewlineInInlineTable));
                    }
                }
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(table);
                }
                Some(b'\n' | b'\r') => return Err(self.err(TomlErrorCode::NewlineInInlineTable)),
                _ => return Err(self.err(TomlErrorCode::UnexpectedToken)),
            }
        }
    }
}

fn ensure_table<'a>(
    root: &'a mut TableNode,
    path: &[String],
    line: usize,
    mark_explicit: bool,
) -> Result<&'a mut TableNode, TomlError> {
    let mut cur = root;
    for (idx, seg) in path.iter().enumerate() {
        let is_last = idx + 1 == path.len();
        if !cur.entries.contains_key(seg) {
            cur.entries.insert(
                seg.clone(),
                NodeValue::Table(TableNode::new(is_last && mark_explicit, false)),
            );
        } else {
            match cur.entries.get_mut(seg) {
                Some(NodeValue::Table(t)) => {
                    if t.inline {
                        return Err(TomlError {
                            code: TomlErrorCode::TypeConflict,
                            line,
                        });
                    }
                    if is_last && mark_explicit {
                        if t.explicit {
                            return Err(TomlError {
                                code: TomlErrorCode::DuplicateTable,
                                line,
                            });
                        }
                        t.explicit = true;
                    }
                }
                _ => {
                    return Err(TomlError {
                        code: TomlErrorCode::TypeConflict,
                        line,
                    });
                }
            }
        }
        cur = match cur.entries.get_mut(seg) {
            Some(NodeValue::Table(t)) => t,
            _ => unreachable!(),
        };
    }
    Ok(cur)
}

fn insert_path(
    table: &mut TableNode,
    path: &[String],
    value: NodeValue,
    line: usize,
) -> Result<(), TomlError> {
    let target = if path.len() > 1 {
        ensure_table(table, &path[..path.len() - 1], line, false)?
    } else {
        table
    };
    let leaf = &path[path.len() - 1];
    if target.entries.contains_key(leaf) {
        return Err(TomlError {
            code: TomlErrorCode::DuplicateKey,
            line,
        });
    }
    target.entries.insert(leaf.clone(), value);
    Ok(())
}

pub fn parse_toml(input: &str) -> Result<BTreeMap<String, TomlValue>, TomlError> {
    let mut parser = Parser::new(input);
    let mut root = TableNode::new(true, false);
    let mut current_table_path: Vec<String> = Vec::new();

    loop {
        parser.skip_ws_and_comments(true);
        let Some(b) = parser.peek() else {
            break;
        };
        if b == b'[' {
            let header_line = parser.line;
            parser.pos += 1;
            let path = parser.parse_key_path()?;
            parser.skip_ws();
            if parser.peek() != Some(b']') {
                return Err(parser.err(TomlErrorCode::UnexpectedToken));
            }
            parser.pos += 1;
            parser.expect_eol_or_eof()?;
            ensure_table(&mut root, &path, header_line, true)?;
            current_table_path = path;
        } else {
            let key_line = parser.line;
            let path = parser.parse_key_path()?;
            parser.skip_ws();
            if parser.peek() != Some(b'=') {
                return Err(parser.err(TomlErrorCode::UnexpectedToken));
            }
            parser.pos += 1;
            let value = parser.parse_value()?;
            parser.expect_eol_or_eof()?;
            let active = ensure_table(&mut root, &current_table_path, key_line, false)?;
            insert_path(active, &path, value, key_line)?;
        }
    }

    Ok(root.into_toml())
}
