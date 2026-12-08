use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Value {
    Null,
    Bool(bool),
    Int(i64),
    Str(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EvalError {
    LexError,
    ParseError,
    UnknownIdent,
    UnknownFunction,
    ArityMismatch,
    TypeError,
    DivByZero,
    IntOverflow,
    IndexOutOfBounds,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Token {
    Null,
    Bool(bool),
    Int(u64),
    Str(String),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Bang,
    EqEq,
    NotEq,
    Lt,
    Lte,
    Gt,
    Gte,
    AndAnd,
    OrOr,
    NullCoal,
    LParen,
    RParen,
    Comma,
}

fn tokenize(input: &str) -> Result<Vec<Token>, EvalError> {
    let bytes = input.as_bytes();
    let mut pos = 0usize;
    let mut tokens = Vec::new();

    while pos < bytes.len() {
        let b = bytes[pos];
        if b.is_ascii_whitespace() {
            pos += 1;
            continue;
        }
        match b {
            b'+' => {
                tokens.push(Token::Plus);
                pos += 1;
            }
            b'-' => {
                tokens.push(Token::Minus);
                pos += 1;
            }
            b'*' => {
                tokens.push(Token::Star);
                pos += 1;
            }
            b'/' => {
                tokens.push(Token::Slash);
                pos += 1;
            }
            b'%' => {
                tokens.push(Token::Percent);
                pos += 1;
            }
            b'(' => {
                tokens.push(Token::LParen);
                pos += 1;
            }
            b')' => {
                tokens.push(Token::RParen);
                pos += 1;
            }
            b',' => {
                tokens.push(Token::Comma);
                pos += 1;
            }
            b'!' => {
                if bytes.get(pos + 1) == Some(&b'=') {
                    tokens.push(Token::NotEq);
                    pos += 2;
                } else {
                    tokens.push(Token::Bang);
                    pos += 1;
                }
            }
            b'=' => {
                if bytes.get(pos + 1) == Some(&b'=') {
                    tokens.push(Token::EqEq);
                    pos += 2;
                } else {
                    return Err(EvalError::LexError);
                }
            }
            b'<' => {
                if bytes.get(pos + 1) == Some(&b'=') {
                    tokens.push(Token::Lte);
                    pos += 2;
                } else {
                    tokens.push(Token::Lt);
                    pos += 1;
                }
            }
            b'>' => {
                if bytes.get(pos + 1) == Some(&b'=') {
                    tokens.push(Token::Gte);
                    pos += 2;
                } else {
                    tokens.push(Token::Gt);
                    pos += 1;
                }
            }
            b'&' => {
                if bytes.get(pos + 1) == Some(&b'&') {
                    tokens.push(Token::AndAnd);
                    pos += 2;
                } else {
                    return Err(EvalError::LexError);
                }
            }
            b'|' => {
                if bytes.get(pos + 1) == Some(&b'|') {
                    tokens.push(Token::OrOr);
                    pos += 2;
                } else {
                    return Err(EvalError::LexError);
                }
            }
            b'?' => {
                if bytes.get(pos + 1) == Some(&b'?') {
                    tokens.push(Token::NullCoal);
                    pos += 2;
                } else {
                    return Err(EvalError::LexError);
                }
            }
            b'"' => {
                pos += 1;
                let mut s = String::new();
                let mut closed = false;
                while pos < bytes.len() {
                    let cur = bytes[pos];
                    if cur == b'"' {
                        pos += 1;
                        closed = true;
                        break;
                    }
                    if cur == b'\\' {
                        pos += 1;
                        let esc = *bytes.get(pos).ok_or(EvalError::LexError)?;
                        pos += 1;
                        match esc {
                            b'n' => s.push('\n'),
                            b'r' => s.push('\r'),
                            b't' => s.push('\t'),
                            b'"' => s.push('"'),
                            b'\\' => s.push('\\'),
                            _ => return Err(EvalError::LexError),
                        }
                    } else {
                        let rest = std::str::from_utf8(&bytes[pos..])
                            .map_err(|_| EvalError::LexError)?;
                        let ch = rest.chars().next().ok_or(EvalError::LexError)?;
                        s.push(ch);
                        pos += ch.len_utf8();
                    }
                }
                if !closed {
                    return Err(EvalError::LexError);
                }
                tokens.push(Token::Str(s));
            }
            b'0'..=b'9' => {
                let start = pos;
                while pos < bytes.len() && bytes[pos].is_ascii_digit() {
                    pos += 1;
                }
                let raw = std::str::from_utf8(&bytes[start..pos]).map_err(|_| EvalError::LexError)?;
                let val = raw.parse::<u64>().map_err(|_| EvalError::IntOverflow)?;
                tokens.push(Token::Int(val));
            }
            b'a'..=b'z' | b'A'..=b'Z' | b'_' => {
                let start = pos;
                while pos < bytes.len()
                    && (bytes[pos].is_ascii_alphanumeric() || bytes[pos] == b'_')
                {
                    pos += 1;
                }
                let word = std::str::from_utf8(&bytes[start..pos]).map_err(|_| EvalError::LexError)?;
                match word {
                    "null" => tokens.push(Token::Null),
                    "true" => tokens.push(Token::Bool(true)),
                    "false" => tokens.push(Token::Bool(false)),
                    _ => tokens.push(Token::Ident(word.to_string())),
                }
            }
            _ => return Err(EvalError::LexError),
        }
    }
    Ok(tokens)
}

#[derive(Debug, Clone)]
enum Expr {
    Null,
    Bool(bool),
    IntLit(u64),
    Str(String),
    Ident(String),
    UnaryNeg(Box<Expr>),
    UnaryNot(Box<Expr>),
    Binary(BinOp, Box<Expr>, Box<Expr>),
    Call(String, Vec<Expr>),
}

#[derive(Debug, Clone, Copy)]
enum BinOp {
    NullCoal,
    Or,
    And,
    Eq,
    Neq,
    Lt,
    Lte,
    Gt,
    Gte,
    Add,
    Sub,
    Mul,
    Div,
    Rem,
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

fn infix_bp(tok: &Token) -> Option<(u8, u8, BinOp)> {
    match tok {
        Token::NullCoal => Some((2, 1, BinOp::NullCoal)), // right-associative
        Token::OrOr => Some((3, 4, BinOp::Or)),
        Token::AndAnd => Some((5, 6, BinOp::And)),
        Token::EqEq => Some((7, 8, BinOp::Eq)),
        Token::NotEq => Some((7, 8, BinOp::Neq)),
        Token::Lt => Some((9, 10, BinOp::Lt)),
        Token::Lte => Some((9, 10, BinOp::Lte)),
        Token::Gt => Some((9, 10, BinOp::Gt)),
        Token::Gte => Some((9, 10, BinOp::Gte)),
        Token::Plus => Some((11, 12, BinOp::Add)),
        Token::Minus => Some((11, 12, BinOp::Sub)),
        Token::Star => Some((13, 14, BinOp::Mul)),
        Token::Slash => Some((13, 14, BinOp::Div)),
        Token::Percent => Some((13, 14, BinOp::Rem)),
        _ => None,
    }
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<Token> {
        if self.pos < self.tokens.len() {
            let t = self.tokens[self.pos].clone();
            self.pos += 1;
            Some(t)
        } else {
            None
        }
    }

    fn parse_expr(&mut self, min_bp: u8) -> Result<Expr, EvalError> {
        let tok = self.next().ok_or(EvalError::ParseError)?;
        let mut lhs = match tok {
            Token::Null => Expr::Null,
            Token::Bool(b) => Expr::Bool(b),
            Token::Int(n) => Expr::IntLit(n),
            Token::Str(s) => Expr::Str(s),
            Token::Ident(name) => {
                if matches!(self.peek(), Some(Token::LParen)) {
                    self.next(); // '('
                    let mut args = Vec::new();
                    if !matches!(self.peek(), Some(Token::RParen)) {
                        loop {
                            args.push(self.parse_expr(0)?);
                            match self.peek() {
                                Some(Token::Comma) => {
                                    self.next();
                                }
                                Some(Token::RParen) => break,
                                _ => return Err(EvalError::ParseError),
                            }
                        }
                    }
                    self.next(); // ')'
                    Expr::Call(name, args)
                } else {
                    Expr::Ident(name)
                }
            }
            Token::Minus => {
                let rhs = self.parse_expr(15)?;
                Expr::UnaryNeg(Box::new(rhs))
            }
            Token::Bang => {
                let rhs = self.parse_expr(15)?;
                Expr::UnaryNot(Box::new(rhs))
            }
            Token::LParen => {
                let inner = self.parse_expr(0)?;
                if !matches!(self.next(), Some(Token::RParen)) {
                    return Err(EvalError::ParseError);
                }
                inner
            }
            _ => return Err(EvalError::ParseError),
        };

        while let Some(next_tok) = self.peek() {
            let Some((lbp, rbp, op)) = infix_bp(next_tok) else {
                break;
            };
            if lbp < min_bp {
                break;
            }
            self.next();
            let rhs = self.parse_expr(rbp)?;
            lhs = Expr::Binary(op, Box::new(lhs), Box::new(rhs));
        }
        Ok(lhs)
    }
}

pub type CustomFn = dyn Fn(&[Value]) -> Result<Value, EvalError>;

pub struct EvalEnv<'a> {
    pub vars: BTreeMap<String, Value>,
    pub fns: BTreeMap<String, &'a CustomFn>,
}

fn eval_builtin(name: &str, args: &[Value]) -> Option<Result<Value, EvalError>> {
    match name {
        "len" => Some(if args.len() != 1 {
            Err(EvalError::ArityMismatch)
        } else if let Value::Str(s) = &args[0] {
            Ok(Value::Int(s.chars().count() as i64))
        } else {
            Err(EvalError::TypeError)
        }),
        "abs" => Some(if args.len() != 1 {
            Err(EvalError::ArityMismatch)
        } else if let Value::Int(n) = args[0] {
            n.checked_abs().map(Value::Int).ok_or(EvalError::IntOverflow)
        } else {
            Err(EvalError::TypeError)
        }),
        "min" | "max" => Some(if args.len() != 2 {
            Err(EvalError::ArityMismatch)
        } else if let (Value::Int(a), Value::Int(b)) = (&args[0], &args[1]) {
            Ok(Value::Int(if name == "min" { *a.min(b) } else { *a.max(b) }))
        } else {
            Err(EvalError::TypeError)
        }),
        "substr" => Some(if args.len() != 3 {
            Err(EvalError::ArityMismatch)
        } else if let (Value::Str(s), Value::Int(start), Value::Int(len)) =
            (&args[0], &args[1], &args[2])
        {
            if *start < 0 || *len < 0 {
                return Some(Err(EvalError::IndexOutOfBounds));
            }
            let chars: Vec<char> = s.chars().collect();
            let st = *start as usize;
            let ln = *len as usize;
            if st > chars.len() || st.saturating_add(ln) > chars.len() {
                return Some(Err(EvalError::IndexOutOfBounds));
            }
            Ok(Value::Str(chars[st..st + ln].iter().collect()))
        } else {
            Err(EvalError::TypeError)
        }),
        "to_str" => Some(if args.len() != 1 {
            Err(EvalError::ArityMismatch)
        } else {
            Ok(Value::Str(match &args[0] {
                Value::Null => "null".to_string(),
                Value::Bool(b) => b.to_string(),
                Value::Int(i) => i.to_string(),
                Value::Str(s) => s.clone(),
            }))
        }),
        _ => None,
    }
}

fn eval_expr(expr: &Expr, env: &EvalEnv<'_>) -> Result<Value, EvalError> {
    match expr {
        Expr::Null => Ok(Value::Null),
        Expr::Bool(b) => Ok(Value::Bool(*b)),
        Expr::IntLit(n) => i64::try_from(*n).map(Value::Int).map_err(|_| EvalError::IntOverflow),
        Expr::Str(s) => Ok(Value::Str(s.clone())),
        Expr::Ident(name) => env.vars.get(name).cloned().ok_or(EvalError::UnknownIdent),
        Expr::UnaryNeg(inner) => {
            if let Expr::IntLit(n) = inner.as_ref() {
                if *n == (i64::MAX as u64) + 1 {
                    return Ok(Value::Int(i64::MIN));
                }
            }
            match eval_expr(inner, env)? {
                Value::Int(i) => i.checked_neg().map(Value::Int).ok_or(EvalError::IntOverflow),
                _ => Err(EvalError::TypeError),
            }
        }
        Expr::UnaryNot(inner) => match eval_expr(inner, env)? {
            Value::Bool(b) => Ok(Value::Bool(!b)),
            _ => Err(EvalError::TypeError),
        },
        Expr::Call(name, arg_exprs) => {
            let mut args = Vec::with_capacity(arg_exprs.len());
            for ae in arg_exprs {
                args.push(eval_expr(ae, env)?);
            }
            if let Some(custom) = env.fns.get(name) {
                return custom(&args);
            }
            if let Some(res) = eval_builtin(name, &args) {
                return res;
            }
            Err(EvalError::UnknownFunction)
        }
        Expr::Binary(op, lhs, rhs) => match op {
            BinOp::NullCoal => {
                let l = eval_expr(lhs, env)?;
                if l != Value::Null {
                    Ok(l)
                } else {
                    eval_expr(rhs, env)
                }
            }
            BinOp::And => match eval_expr(lhs, env)? {
                Value::Bool(false) => Ok(Value::Bool(false)),
                Value::Bool(true) => match eval_expr(rhs, env)? {
                    Value::Bool(b) => Ok(Value::Bool(b)),
                    _ => Err(EvalError::TypeError),
                },
                _ => Err(EvalError::TypeError),
            },
            BinOp::Or => match eval_expr(lhs, env)? {
                Value::Bool(true) => Ok(Value::Bool(true)),
                Value::Bool(false) => match eval_expr(rhs, env)? {
                    Value::Bool(b) => Ok(Value::Bool(b)),
                    _ => Err(EvalError::TypeError),
                },
                _ => Err(EvalError::TypeError),
            },
            BinOp::Eq => Ok(Value::Bool(eval_expr(lhs, env)? == eval_expr(rhs, env)?)),
            BinOp::Neq => Ok(Value::Bool(eval_expr(lhs, env)? != eval_expr(rhs, env)?)),
            BinOp::Lt | BinOp::Lte | BinOp::Gt | BinOp::Gte => {
                let l = eval_expr(lhs, env)?;
                let r = eval_expr(rhs, env)?;
                let ord = match (l, r) {
                    (Value::Int(a), Value::Int(b)) => a.cmp(&b),
                    (Value::Str(a), Value::Str(b)) => a.as_bytes().cmp(b.as_bytes()),
                    _ => return Err(EvalError::TypeError),
                };
                let ok = match op {
                    BinOp::Lt => ord.is_lt(),
                    BinOp::Lte => ord.is_le(),
                    BinOp::Gt => ord.is_gt(),
                    BinOp::Gte => ord.is_ge(),
                    _ => unreachable!(),
                };
                Ok(Value::Bool(ok))
            }
            BinOp::Add => match (eval_expr(lhs, env)?, eval_expr(rhs, env)?) {
                (Value::Int(a), Value::Int(b)) => {
                    a.checked_add(b).map(Value::Int).ok_or(EvalError::IntOverflow)
                }
                (Value::Str(mut a), Value::Str(b)) => {
                    a.push_str(&b);
                    Ok(Value::Str(a))
                }
                _ => Err(EvalError::TypeError),
            },
            BinOp::Sub => match (eval_expr(lhs, env)?, eval_expr(rhs, env)?) {
                (Value::Int(a), Value::Int(b)) => {
                    a.checked_sub(b).map(Value::Int).ok_or(EvalError::IntOverflow)
                }
                _ => Err(EvalError::TypeError),
            },
            BinOp::Mul => match (eval_expr(lhs, env)?, eval_expr(rhs, env)?) {
                (Value::Int(a), Value::Int(b)) => {
                    a.checked_mul(b).map(Value::Int).ok_or(EvalError::IntOverflow)
                }
                _ => Err(EvalError::TypeError),
            },
            BinOp::Div => match (eval_expr(lhs, env)?, eval_expr(rhs, env)?) {
                (Value::Int(_), Value::Int(0)) => Err(EvalError::DivByZero),
                (Value::Int(a), Value::Int(b)) => {
                    a.checked_div(b).map(Value::Int).ok_or(EvalError::IntOverflow)
                }
                _ => Err(EvalError::TypeError),
            },
            BinOp::Rem => match (eval_expr(lhs, env)?, eval_expr(rhs, env)?) {
                (Value::Int(_), Value::Int(0)) => Err(EvalError::DivByZero),
                (Value::Int(a), Value::Int(b)) => {
                    a.checked_rem(b).map(Value::Int).ok_or(EvalError::IntOverflow)
                }
                _ => Err(EvalError::TypeError),
            },
        },
    }
}

pub fn evaluate(input: &str, env: &EvalEnv<'_>) -> Result<Value, EvalError> {
    let tokens = tokenize(input)?;
    if tokens.is_empty() {
        return Err(EvalError::ParseError);
    }
    let mut parser = Parser { tokens, pos: 0 };
    let expr = parser.parse_expr(0)?;
    if parser.peek().is_some() {
        return Err(EvalError::ParseError);
    }
    eval_expr(&expr, env)
}
