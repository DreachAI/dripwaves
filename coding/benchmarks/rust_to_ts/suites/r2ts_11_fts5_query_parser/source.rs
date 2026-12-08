#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QueryNode {
    Term {
        value: String,
        prefix: bool,
    },
    Phrase {
        terms: Vec<String>,
        prefix: bool,
    },
    Near {
        terms: Vec<QueryNode>,
        distance: u32,
    },
    ColFilter {
        columns: Vec<String>,
        negated: bool,
        expr: Box<QueryNode>,
    },
    Not(Box<QueryNode>, Box<QueryNode>),
    And(Box<QueryNode>, Box<QueryNode>),
    Or(Box<QueryNode>, Box<QueryNode>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueryErrorCode {
    EmptyQuery,
    UnterminatedString,
    EmptyPhrase,
    UnexpectedToken,
    UnclosedParen,
    UnclosedBrace,
    InvalidColumnFilter,
    InvalidNearDistance,
    NearRequiresTwoTerms,
    UnexpectedOperator,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueryError {
    pub code: QueryErrorCode,
    pub byte_offset: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum TokKind {
    Word(String),
    Phrase(String),
    Star,
    Colon,
    Minus,
    LParen,
    RParen,
    LBrace,
    RBrace,
    Comma,
    And,
    Or,
    Not,
    Near,
}

#[derive(Debug, Clone)]
struct Token {
    kind: TokKind,
    byte_offset: usize,
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn tokenize(input: &str) -> Result<Vec<Token>, QueryError> {
    let mut tokens = Vec::new();
    let mut chars = input.char_indices().peekable();

    while let Some(&(pos, ch)) = chars.peek() {
        if ch.is_whitespace() {
            chars.next();
            continue;
        }
        match ch {
            '*' => {
                chars.next();
                tokens.push(Token {
                    kind: TokKind::Star,
                    byte_offset: pos,
                });
            }
            ':' => {
                chars.next();
                tokens.push(Token {
                    kind: TokKind::Colon,
                    byte_offset: pos,
                });
            }
            '-' => {
                chars.next();
                tokens.push(Token {
                    kind: TokKind::Minus,
                    byte_offset: pos,
                });
            }
            '(' => {
                chars.next();
                tokens.push(Token {
                    kind: TokKind::LParen,
                    byte_offset: pos,
                });
            }
            ')' => {
                chars.next();
                tokens.push(Token {
                    kind: TokKind::RParen,
                    byte_offset: pos,
                });
            }
            '{' => {
                chars.next();
                tokens.push(Token {
                    kind: TokKind::LBrace,
                    byte_offset: pos,
                });
            }
            '}' => {
                chars.next();
                tokens.push(Token {
                    kind: TokKind::RBrace,
                    byte_offset: pos,
                });
            }
            ',' => {
                chars.next();
                tokens.push(Token {
                    kind: TokKind::Comma,
                    byte_offset: pos,
                });
            }
            '"' => {
                chars.next();
                let mut content = String::new();
                let mut closed = false;
                while let Some((_, c)) = chars.next() {
                    if c == '"' {
                        if let Some(&(_, '"')) = chars.peek() {
                            chars.next();
                            content.push('"');
                        } else {
                            closed = true;
                            break;
                        }
                    } else {
                        content.push(c);
                    }
                }
                if !closed {
                    return Err(QueryError {
                        code: QueryErrorCode::UnterminatedString,
                        byte_offset: pos,
                    });
                }
                tokens.push(Token {
                    kind: TokKind::Phrase(content),
                    byte_offset: pos,
                });
            }
            c if is_word_char(c) => {
                let start = pos;
                let mut end = pos + c.len_utf8();
                chars.next();
                while let Some(&(p, next_c)) = chars.peek() {
                    if is_word_char(next_c) {
                        end = p + next_c.len_utf8();
                        chars.next();
                    } else {
                        break;
                    }
                }
                let word = &input[start..end];
                let kind = match word {
                    "AND" => TokKind::And,
                    "OR" => TokKind::Or,
                    "NOT" => TokKind::Not,
                    "NEAR" => TokKind::Near,
                    _ => TokKind::Word(word.to_string()),
                };
                tokens.push(Token {
                    kind,
                    byte_offset: start,
                });
            }
            _ => {
                return Err(QueryError {
                    code: QueryErrorCode::UnexpectedToken,
                    byte_offset: pos,
                });
            }
        }
    }
    Ok(tokens)
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
    input_len: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn peek_at(&self, offset: usize) -> Option<&Token> {
        self.tokens.get(self.pos + offset)
    }

    fn next(&mut self) -> Option<Token> {
        if self.pos < self.tokens.len() {
            let tok = self.tokens[self.pos].clone();
            self.pos += 1;
            Some(tok)
        } else {
            None
        }
    }

    fn cur_offset(&self) -> usize {
        self.peek().map_or(self.input_len, |t| t.byte_offset)
    }

    fn parse_or(&mut self) -> Result<QueryNode, QueryError> {
        let mut left = self.parse_and()?;
        while matches!(self.peek().map(|t| &t.kind), Some(TokKind::Or)) {
            self.next();
            let right = self.parse_and()?;
            left = QueryNode::Or(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn can_start_primary(&self) -> bool {
        matches!(
            self.peek().map(|t| &t.kind),
            Some(
                TokKind::Word(_)
                    | TokKind::Phrase(_)
                    | TokKind::LParen
                    | TokKind::LBrace
                    | TokKind::Minus
                    | TokKind::Near
            )
        )
    }

    fn parse_and(&mut self) -> Result<QueryNode, QueryError> {
        let mut left = self.parse_not()?;
        loop {
            if matches!(self.peek().map(|t| &t.kind), Some(TokKind::And)) {
                self.next();
                let right = self.parse_not()?;
                left = QueryNode::And(Box::new(left), Box::new(right));
            } else if self.can_start_primary() {
                let right = self.parse_not()?;
                left = QueryNode::And(Box::new(left), Box::new(right));
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_not(&mut self) -> Result<QueryNode, QueryError> {
        let mut left = self.parse_primary()?;
        while matches!(self.peek().map(|t| &t.kind), Some(TokKind::Not)) {
            self.next();
            let right = self.parse_primary()?;
            left = QueryNode::Not(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn parse_primary(&mut self) -> Result<QueryNode, QueryError> {
        let tok = match self.peek() {
            Some(t) => t.clone(),
            None => {
                return Err(QueryError {
                    code: QueryErrorCode::UnexpectedToken,
                    byte_offset: self.input_len,
                });
            }
        };

        match tok.kind {
            TokKind::And | TokKind::Or | TokKind::Not => Err(QueryError {
                code: QueryErrorCode::UnexpectedOperator,
                byte_offset: tok.byte_offset,
            }),
            TokKind::LParen => {
                self.next();
                let inner = self.parse_or()?;
                match self.peek() {
                    Some(t) if matches!(t.kind, TokKind::RParen) => {
                        self.next();
                        Ok(inner)
                    }
                    _ => Err(QueryError {
                        code: QueryErrorCode::UnclosedParen,
                        byte_offset: tok.byte_offset,
                    }),
                }
            }
            TokKind::Near => self.parse_near(),
            TokKind::Minus => self.parse_col_filter(true),
            TokKind::LBrace => self.parse_col_filter(false),
            TokKind::Word(ref w) => {
                if matches!(self.peek_at(1).map(|t| &t.kind), Some(TokKind::Colon)) {
                    let col = w.clone();
                    self.next(); // word
                    self.next(); // ':'
                    let expr = self.parse_primary()?;
                    Ok(QueryNode::ColFilter {
                        columns: vec![col],
                        negated: false,
                        expr: Box::new(expr),
                    })
                } else {
                    self.next();
                    let prefix = if matches!(self.peek().map(|t| &t.kind), Some(TokKind::Star)) {
                        self.next();
                        true
                    } else {
                        false
                    };
                    Ok(QueryNode::Term {
                        value: w.clone(),
                        prefix,
                    })
                }
            }
            TokKind::Phrase(ref raw) => {
                self.next();
                let parts: Vec<String> = raw.split_whitespace().map(|s| s.to_string()).collect();
                if parts.is_empty() {
                    return Err(QueryError {
                        code: QueryErrorCode::EmptyPhrase,
                        byte_offset: tok.byte_offset,
                    });
                }
                let prefix = if matches!(self.peek().map(|t| &t.kind), Some(TokKind::Star)) {
                    self.next();
                    true
                } else {
                    false
                };
                Ok(QueryNode::Phrase {
                    terms: parts,
                    prefix,
                })
            }
            _ => Err(QueryError {
                code: QueryErrorCode::UnexpectedToken,
                byte_offset: tok.byte_offset,
            }),
        }
    }

    fn parse_col_filter(&mut self, negated: bool) -> Result<QueryNode, QueryError> {
        let start_offset = self.cur_offset();
        if negated {
            self.next(); // '-'
        }
        let mut columns = Vec::new();
        match self.peek().map(|t| t.kind.clone()) {
            Some(TokKind::Word(w)) => {
                self.next();
                columns.push(w);
            }
            Some(TokKind::LBrace) => {
                let brace_pos = self.cur_offset();
                self.next();
                while let Some(t) = self.peek() {
                    match &t.kind {
                        TokKind::Word(w) => {
                            columns.push(w.clone());
                            self.next();
                        }
                        TokKind::RBrace => {
                            self.next();
                            if columns.is_empty() {
                                return Err(QueryError {
                                    code: QueryErrorCode::InvalidColumnFilter,
                                    byte_offset: brace_pos,
                                });
                            }
                            break;
                        }
                        _ => {
                            return Err(QueryError {
                                code: QueryErrorCode::InvalidColumnFilter,
                                byte_offset: t.byte_offset,
                            });
                        }
                    }
                }
                if columns.is_empty() {
                    return Err(QueryError {
                        code: QueryErrorCode::UnclosedBrace,
                        byte_offset: brace_pos,
                    });
                }
                // Check if we actually consumed RBrace
                let prev = &self.tokens[self.pos - 1];
                if !matches!(prev.kind, TokKind::RBrace) {
                    return Err(QueryError {
                        code: QueryErrorCode::UnclosedBrace,
                        byte_offset: brace_pos,
                    });
                }
            }
            _ => {
                return Err(QueryError {
                    code: QueryErrorCode::InvalidColumnFilter,
                    byte_offset: start_offset,
                });
            }
        }
        if !matches!(self.peek().map(|t| &t.kind), Some(TokKind::Colon)) {
            return Err(QueryError {
                code: QueryErrorCode::InvalidColumnFilter,
                byte_offset: self.cur_offset(),
            });
        }
        self.next(); // ':'
        let expr = self.parse_primary()?;
        Ok(QueryNode::ColFilter {
            columns,
            negated,
            expr: Box::new(expr),
        })
    }

    fn parse_near(&mut self) -> Result<QueryNode, QueryError> {
        let near_tok = self.next().unwrap();
        if !matches!(self.peek().map(|t| &t.kind), Some(TokKind::LParen)) {
            return Err(QueryError {
                code: QueryErrorCode::UnexpectedToken,
                byte_offset: self.cur_offset(),
            });
        }
        let open_pos = self.cur_offset();
        self.next(); // '('

        let mut terms = Vec::new();
        while let Some(tok) = self.peek() {
            match &tok.kind {
                TokKind::Word(w) => {
                    let word = w.clone();
                    self.next();
                    let prefix = if matches!(self.peek().map(|t| &t.kind), Some(TokKind::Star)) {
                        self.next();
                        true
                    } else {
                        false
                    };
                    terms.push(QueryNode::Term {
                        value: word,
                        prefix,
                    });
                }
                TokKind::Phrase(raw) => {
                    let phrase_pos = tok.byte_offset;
                    let raw_owned = raw.clone();
                    self.next();
                    let parts: Vec<String> = raw_owned
                        .split_whitespace()
                        .map(|s| s.to_string())
                        .collect();
                    if parts.is_empty() {
                        return Err(QueryError {
                            code: QueryErrorCode::EmptyPhrase,
                            byte_offset: phrase_pos,
                        });
                    }
                    let prefix = if matches!(self.peek().map(|t| &t.kind), Some(TokKind::Star)) {
                        self.next();
                        true
                    } else {
                        false
                    };
                    terms.push(QueryNode::Phrase {
                        terms: parts,
                        prefix,
                    });
                }
                TokKind::Comma | TokKind::RParen => break,
                _ => {
                    return Err(QueryError {
                        code: QueryErrorCode::UnexpectedToken,
                        byte_offset: tok.byte_offset,
                    });
                }
            }
        }

        let mut distance: u32 = 10;
        if matches!(self.peek().map(|t| &t.kind), Some(TokKind::Comma)) {
            self.next(); // ','
            match self.peek() {
                Some(t) => match &t.kind {
                    TokKind::Word(num_s) if num_s.bytes().all(|b| b.is_ascii_digit()) => {
                        distance = num_s.parse::<u32>().map_err(|_| QueryError {
                            code: QueryErrorCode::InvalidNearDistance,
                            byte_offset: t.byte_offset,
                        })?;
                        self.next();
                    }
                    _ => {
                        return Err(QueryError {
                            code: QueryErrorCode::InvalidNearDistance,
                            byte_offset: t.byte_offset,
                        });
                    }
                },
                None => {
                    return Err(QueryError {
                        code: QueryErrorCode::InvalidNearDistance,
                        byte_offset: self.input_len,
                    });
                }
            }
        }

        if !matches!(self.peek().map(|t| &t.kind), Some(TokKind::RParen)) {
            return Err(QueryError {
                code: QueryErrorCode::UnclosedParen,
                byte_offset: open_pos,
            });
        }
        self.next(); // ')'

        if terms.len() < 2 {
            return Err(QueryError {
                code: QueryErrorCode::NearRequiresTwoTerms,
                byte_offset: near_tok.byte_offset,
            });
        }

        Ok(QueryNode::Near { terms, distance })
    }
}

pub fn parse_query(input: &str) -> Result<QueryNode, QueryError> {
    let tokens = tokenize(input)?;
    if tokens.is_empty() {
        return Err(QueryError {
            code: QueryErrorCode::EmptyQuery,
            byte_offset: 0,
        });
    }
    let mut parser = Parser {
        tokens,
        pos: 0,
        input_len: input.len(),
    };
    let node = parser.parse_or()?;
    if let Some(extra) = parser.peek() {
        return Err(QueryError {
            code: QueryErrorCode::UnexpectedToken,
            byte_offset: extra.byte_offset,
        });
    }
    Ok(node)
}

pub fn format_query(node: &QueryNode) -> String {
    match node {
        QueryNode::Term { value, prefix } => {
            if *prefix {
                format!("prefix({value}*)")
            } else {
                format!("term({value})")
            }
        }
        QueryNode::Phrase { terms, prefix } => {
            let joined = terms.join(" ");
            if *prefix {
                format!("phrase_prefix(\"{joined}\"*)")
            } else {
                format!("phrase(\"{joined}\")")
            }
        }
        QueryNode::Near { terms, distance } => {
            let inner: Vec<String> = terms.iter().map(format_query).collect();
            format!("near({distance}, {})", inner.join(", "))
        }
        QueryNode::ColFilter {
            columns,
            negated,
            expr,
        } => {
            let neg = if *negated { "-" } else { "" };
            let cols = if columns.len() == 1 {
                columns[0].clone()
            } else {
                format!("{{{}}}", columns.join(" "))
            };
            format!("col({neg}{cols}: {})", format_query(expr))
        }
        QueryNode::Not(a, b) => format!("(not {} {})", format_query(a), format_query(b)),
        QueryNode::And(a, b) => format!("(and {} {})", format_query(a), format_query(b)),
        QueryNode::Or(a, b) => format!("(or {} {})", format_query(a), format_query(b)),
    }
}
