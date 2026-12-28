//! Parser for the JavaScript expression subset Reel accepts in {braces}. Produces an AST that
//! eval.rs evaluates with JS semantics. Anything outside the subset is an error that names it.
use crate::value::Value;
use std::rc::Rc;

#[derive(Clone, Debug, PartialEq)]
enum Tok {
    /// a regular expression literal (not supported; lexed so its errors match V8's)
    Regex,
    Num(f64),
    Str(String),
    /// cooked string parts and the source of each ${...}
    Tmpl(Vec<String>, Vec<String>),
    Ident(String),
    P(&'static str),
    End,
}

#[derive(Clone, Debug)]
struct Token {
    tok: Tok,
    start: usize,
    end: usize,
}

const PUNCT: &[&str] = &[
    ">>>=", "...", "===", "!==", ">>>", "**=", "<<=", ">>=", "&&=", "||=", "??=", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<", ">>", "(", ")", "[", "]", "{", "}", ",", ".", ";", ":", "?", "+", "-", "*", "/", "%", "<", ">", "!", "~", "&", "|", "^", "=",
];

const RESERVED: &[&str] = &[
    "break", "case", "catch", "class", "const", "continue", "debugger", "default", "do", "else", "export", "extends", "finally", "for", "function", "if", "import", "return", "super", "switch", "throw", "try", "var", "while", "with", "yield", "let", "static", "enum", "await", "implements", "package", "protected", "interface", "private", "public", "new", "this",
];

pub type PResult<T> = Result<T, String>;

fn is_id_start(c: char) -> bool {
    c == '_' || c == '$' || c.is_ascii_alphabetic() || (!c.is_ascii() && c.is_alphabetic())
}
fn is_id_part(c: char) -> bool {
    is_id_start(c) || c.is_ascii_digit() || (!c.is_ascii() && c.is_alphanumeric())
}

/// Index just past the `}` that closes a `${` whose expression starts at `i` (nested strings,
/// templates and braces are skipped).
fn template_expr_end(s: &[char], i: usize) -> PResult<usize> {
    template_expr_end_at(s, i, 0)
}

fn template_expr_end_at(s: &[char], mut i: usize, nest: usize) -> PResult<usize> {
    if nest > MAX_PARSE_DEPTH {
        return Err("expression is nested too deeply".into());
    }
    let mut depth = 0usize;
    while i < s.len() {
        match s[i] {
            '}' if depth == 0 => return Ok(i),
            '{' => depth += 1,
            '}' => depth -= 1,
            q @ ('\'' | '"') => {
                i += 1;
                while i < s.len() && s[i] != q {
                    if s[i] == '\\' {
                        i += 1;
                    }
                    i += 1;
                }
            }
            '`' => {
                i += 1;
                while i < s.len() && s[i] != '`' {
                    if s[i] == '\\' {
                        i += 1;
                    } else if s[i] == '$' && s.get(i + 1) == Some(&'{') {
                        i = template_expr_end_at(s, i + 2, nest + 1)?;
                    }
                    i += 1;
                }
            }
            _ => {}
        }
        i += 1;
    }
    Err("Unterminated template literal".into())
}

fn lex(src: &str) -> PResult<Vec<Token>> {
    let s: Vec<char> = src.chars().collect();
    // byte offsets for slicing source text later
    let mut offs = Vec::with_capacity(s.len() + 1);
    let mut o = 0;
    for c in &s {
        offs.push(o);
        o += c.len_utf8();
    }
    offs.push(o);
    let mut out = vec![];
    let mut i = 0;
    while i < s.len() {
        let c = s[i];
        if crate::regex::is_ws(c) {
            i += 1;
            continue;
        }
        if c == '/' && s.get(i + 1) == Some(&'*') {
            let close = (i + 2..s.len().saturating_sub(1)).find(|&j| s[j] == '*' && s[j + 1] == '/');
            i = close.map(|j| j + 2).ok_or("Invalid or unexpected token")?;
            continue;
        }
        if c == '/' && s.get(i + 1) == Some(&'/') {
            return Err("comments (//) are not supported in Reel expressions".into());
        }
        let start = i;
        let tok = if is_id_start(c) {
            let mut j = i;
            while j < s.len() && is_id_part(s[j]) {
                j += 1;
            }
            i = j;
            Tok::Ident(s[start..j].iter().collect())
        } else if c.is_ascii_digit() || (c == '.' && s.get(i + 1).map(|d| d.is_ascii_digit()).unwrap_or(false)) {
            let (v, j) = lex_number(&s, i)?;
            i = j;
            Tok::Num(v)
        } else if c == '\'' || c == '"' {
            let (v, j) = lex_string(&s, i + 1, c)?;
            i = j;
            Tok::Str(v)
        } else if c == '`' {
            let (parts, exprs, j) = lex_template(&s, i + 1)?;
            i = j;
            Tok::Tmpl(parts, exprs)
        } else if c == '/' && regex_allowed(out.last().map(|t: &Token| &t.tok)) {
            let j = lex_regex(&s, i)?;
            i = j;
            Tok::Regex
        } else {
            let p = PUNCT.iter().find(|p| p.chars().count() > 0 && s[i..].iter().take(p.len()).copied().eq(p.chars()));
            match p {
                Some(p) if *p == "?." && s.get(i + 2).map(|d| d.is_ascii_digit()).unwrap_or(false) => {
                    i += 1;
                    Tok::P("?")
                }
                Some(p) => {
                    i += p.len();
                    Tok::P(p)
                }
                None => return Err(if c == '#' || c == '@' { "Invalid or unexpected token".into() } else { format!("Invalid or unexpected token '{}'", c) }),
            }
        };
        out.push(Token { tok, start: offs[start], end: offs[i] });
    }
    out.push(Token { tok: Tok::End, start: o, end: o });
    Ok(out)
}

/// A `/` starts a regular expression where an operand is expected, else it divides.
fn regex_allowed(prev: Option<&Tok>) -> bool {
    match prev {
        None => true,
        Some(Tok::P(p)) => !matches!(*p, ")" | "]" | "}"),
        Some(Tok::Ident(w)) => matches!(w.as_str(), "typeof" | "void" | "in" | "instanceof" | "return" | "case" | "delete" | "new" | "of" | "yield" | "await" | "else" | "do" | "throw"),
        Some(_) => false,
    }
}

/// Index past a regular expression literal starting at s[i] == '/'. Flags are checked as V8 checks them.
fn lex_regex(s: &[char], i: usize) -> PResult<usize> {
    let mut j = i + 1;
    let mut in_class = false;
    loop {
        match s.get(j) {
            None | Some('\n') | Some('\r') => return Err("Invalid regular expression: missing /".into()),
            Some('\\') => j += 2,
            Some('[') => {
                in_class = true;
                j += 1;
            }
            Some(']') => {
                in_class = false;
                j += 1;
            }
            Some('/') if !in_class => break,
            Some(_) => j += 1,
        }
    }
    j += 1;
    let fs = j;
    while j < s.len() && is_id_part(s[j]) {
        j += 1;
    }
    let flags: String = s[fs..j].iter().collect();
    let mut seen = String::new();
    for f in flags.chars() {
        if !"dgimsuyv".contains(f) || seen.contains(f) {
            return Err("Invalid regular expression flags".into());
        }
        seen.push(f);
    }
    Ok(j)
}

fn lex_number(s: &[char], i: usize) -> PResult<(f64, usize)> {
    let mut j = i;
    let radix = if s[i] == '0' {
        match s.get(i + 1) {
            Some('x' | 'X') => 16,
            Some('o' | 'O') => 8,
            Some('b' | 'B') => 2,
            _ => 0,
        }
    } else {
        0
    };
    if radix != 0 {
        j += 2;
        let st = j;
        while j < s.len() && (s[j].is_digit(radix) || s[j] == '_') {
            j += 1;
        }
        if j == st || s.get(j).map(|c| is_id_part(*c)).unwrap_or(false) {
            return Err("Invalid or unexpected token".into());
        }
        let digits: String = s[st..j].iter().filter(|c| **c != '_').collect();
        let v = digits.chars().fold(0f64, |a, c| a * radix as f64 + c.to_digit(radix).unwrap() as f64);
        return Ok((v, j));
    }
    let mut text = String::new();
    while j < s.len() && (s[j].is_ascii_digit() || s[j] == '_') {
        if s[j] != '_' {
            text.push(s[j]);
        }
        j += 1;
    }
    if j < s.len() && s[j] == '.' {
        text.push('.');
        j += 1;
        while j < s.len() && (s[j].is_ascii_digit() || s[j] == '_') {
            if s[j] != '_' {
                text.push(s[j]);
            }
            j += 1;
        }
    }
    if j < s.len() && (s[j] == 'e' || s[j] == 'E') {
        let mut k = j + 1;
        let mut e = String::from("e");
        if k < s.len() && (s[k] == '+' || s[k] == '-') {
            e.push(s[k]);
            k += 1;
        }
        let st = k;
        while k < s.len() && s[k].is_ascii_digit() {
            e.push(s[k]);
            k += 1;
        }
        if k == st {
            return Err("Invalid or unexpected token".into());
        }
        text.push_str(&e);
        j = k;
    }
    if s.get(j).map(|c| is_id_start(*c)).unwrap_or(false) {
        return Err("Invalid or unexpected token".into());
    }
    // legacy octal (017) in sloppy mode
    if text.len() > 1 && text.starts_with('0') && text.chars().all(|c| c.is_ascii_digit()) {
        if text.chars().all(|c| c < '8') {
            let v = text.chars().fold(0f64, |a, c| a * 8.0 + (c as u8 - b'0') as f64);
            return Ok((v, j));
        }
    }
    let v: f64 = if text.starts_with('.') { format!("0{}", text).parse().unwrap_or(f64::NAN) } else { text.parse().unwrap_or(f64::NAN) };
    Ok((v, j))
}

/// Reads an escape sequence starting after the backslash at s[i]; returns (units, next index).
fn lex_escape(s: &[char], i: usize, out: &mut Vec<u16>) -> PResult<usize> {
    let c = *s.get(i).ok_or("Invalid or unexpected token")?;
    let simple = match c {
        'n' => Some(10u16),
        'r' => Some(13),
        't' => Some(9),
        'b' => Some(8),
        'f' => Some(12),
        'v' => Some(11),
        _ => None,
    };
    if let Some(u) = simple {
        out.push(u);
        return Ok(i + 1);
    }
    match c {
        '\r' => Ok(if s.get(i + 1) == Some(&'\n') { i + 2 } else { i + 1 }),
        '\n' | '\u{2028}' | '\u{2029}' => Ok(i + 1),
        '0' if !s.get(i + 1).map(|d| d.is_ascii_digit()).unwrap_or(false) => {
            out.push(0);
            Ok(i + 1)
        }
        '1'..='9' | '0' => Err("Octal escape sequences are not supported in Reel expressions".into()),
        'x' => {
            let h: String = s.get(i + 1..i + 3).ok_or("Invalid hexadecimal escape sequence")?.iter().collect();
            let v = u16::from_str_radix(&h, 16).map_err(|_| "Invalid hexadecimal escape sequence".to_string())?;
            out.push(v);
            Ok(i + 3)
        }
        'u' => {
            if s.get(i + 1) == Some(&'{') {
                let close = (i + 2..s.len()).find(|&j| s[j] == '}').ok_or("Invalid Unicode escape sequence")?;
                let h: String = s[i + 2..close].iter().collect();
                let cp = u32::from_str_radix(&h, 16).ok().filter(|v| *v <= 0x10FFFF).ok_or("Invalid Unicode escape sequence")?;
                let mut buf = [0u16; 2];
                out.extend_from_slice(char::from_u32(cp).unwrap_or('\u{FFFD}').encode_utf16(&mut buf));
                Ok(close + 1)
            } else {
                let h: String = s.get(i + 1..i + 5).ok_or("Invalid Unicode escape sequence")?.iter().collect();
                let v = u16::from_str_radix(&h, 16).map_err(|_| "Invalid Unicode escape sequence".to_string())?;
                out.push(v);
                Ok(i + 5)
            }
        }
        other => {
            let mut buf = [0u16; 2];
            out.extend_from_slice(other.encode_utf16(&mut buf));
            Ok(i + 1)
        }
    }
}

fn units_to_string(u: &[u16]) -> String {
    crate::value::from_utf16(u)
}

fn lex_string(s: &[char], mut i: usize, q: char) -> PResult<(String, usize)> {
    let mut units: Vec<u16> = vec![];
    while i < s.len() && s[i] != q {
        match s[i] {
            '\\' => i = lex_escape(s, i + 1, &mut units)?,
            '\n' => return Err("Invalid or unexpected token".into()),
            c => {
                let mut buf = [0u16; 2];
                units.extend_from_slice(c.encode_utf16(&mut buf));
                i += 1;
            }
        }
    }
    if i >= s.len() {
        return Err("Invalid or unexpected token".into());
    }
    Ok((units_to_string(&units), i + 1))
}

fn lex_template(s: &[char], mut i: usize) -> PResult<(Vec<String>, Vec<String>, usize)> {
    let mut parts = vec![];
    let mut exprs = vec![];
    let mut units: Vec<u16> = vec![];
    loop {
        if i >= s.len() {
            return Err("Unterminated template literal".into());
        }
        match s[i] {
            '`' => {
                parts.push(units_to_string(&units));
                return Ok((parts, exprs, i + 1));
            }
            '\\' => i = lex_escape(s, i + 1, &mut units)?,
            '$' if s.get(i + 1) == Some(&'{') => {
                parts.push(units_to_string(&units));
                units.clear();
                let end = template_expr_end(s, i + 2)?;
                exprs.push(s[i + 2..end].iter().collect());
                i = end + 1;
            }
            c => {
                let mut buf = [0u16; 2];
                units.extend_from_slice(c.encode_utf16(&mut buf));
                i += 1;
            }
        }
    }
}

// ---------------- AST ----------------

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Bin {
    Add, Sub, Mul, Div, Rem, Exp, Eq, Ne, StrictEq, StrictNe, Lt, Le, Gt, Ge,
    BitAnd, BitOr, BitXor, Shl, Shr, UShr, In,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Un {
    Neg, Plus, Not, BitNot, Typeof, Void,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Log {
    And, Or, Nullish,
}

pub enum Expr {
    Lit(Value),
    Ident(Rc<str>),
    Template(Vec<Rc<str>>, Vec<Expr>),
    Array(Vec<(bool, Expr)>),
    Object(Vec<(Rc<str>, Expr)>),
    Un(Un, Box<Expr>),
    Bin(Bin, Box<Expr>, Box<Expr>),
    Log(Log, Box<Expr>, Box<Expr>),
    Cond(Box<Expr>, Box<Expr>, Box<Expr>),
    /// obj.name (optional when `?.`)
    Member(Box<Expr>, Rc<str>, bool),
    Index(Box<Expr>, Box<Expr>, bool),
    Call(Box<Expr>, Vec<Expr>, bool),
    /// (expr): ends an optional chain
    Group(Box<Expr>),
    Arrow(Vec<Rc<str>>, Rc<Expr>, Rc<str>),
    Comma(Vec<Expr>),
}

pub struct Parser<'a> {
    src: &'a str,
    toks: Vec<Token>,
    pos: usize,
    depth: usize,
}

const MAX_PARSE_DEPTH: usize = 200;

pub fn parse_expression(src: &str) -> PResult<Expr> {
    parse_at_depth(src, 0)
}

fn parse_at_depth(src: &str, depth: usize) -> PResult<Expr> {
    let toks = lex(src)?;
    let mut p = Parser { src, toks, pos: 0, depth };
    let e = p.expression()?;
    match &p.toks[p.pos].tok {
        Tok::End => Ok(e),
        _ => Err(p.unexpected()),
    }
}

fn describe(t: &Tok) -> String {
    match t {
        Tok::Regex => "regular expression literals are not supported in Reel expressions".into(),
        Tok::Num(_) => "Unexpected number".into(),
        Tok::Str(_) => "Unexpected string".into(),
        Tok::Tmpl(..) => "Unexpected template string".into(),
        Tok::Ident(n) if RESERVED.contains(&n.as_str()) => format!("Unexpected token '{}'", n),
        Tok::Ident(n) => format!("Unexpected identifier '{}'", n),
        Tok::P(p) => format!("Unexpected token '{}'", p),
        // the expression sits inside "return (...)", so the input ends at that closing parenthesis
        Tok::End => "Unexpected token ')'".into(),
    }
}

impl<'a> Parser<'a> {
    fn peek(&self) -> &Tok {
        &self.toks[self.pos].tok
    }
    fn peek_at(&self, n: usize) -> &Tok {
        &self.toks[(self.pos + n).min(self.toks.len() - 1)].tok
    }
    fn unexpected(&self) -> String {
        describe(self.peek())
    }
    fn is_p(&self, p: &str) -> bool {
        matches!(self.peek(), Tok::P(x) if *x == p)
    }
    fn eat_p(&mut self, p: &str) -> bool {
        if self.is_p(p) {
            self.pos += 1;
            true
        } else {
            false
        }
    }
    fn expect_p(&mut self, p: &str) -> PResult<()> {
        if self.eat_p(p) { Ok(()) } else { Err(self.unexpected()) }
    }
    fn enter(&mut self) -> PResult<()> {
        self.depth += 1;
        if self.depth > MAX_PARSE_DEPTH {
            return Err("expression is nested too deeply".into());
        }
        Ok(())
    }
    fn leave(&mut self) {
        self.depth -= 1;
    }

    fn expression(&mut self) -> PResult<Expr> {
        let first = self.assign()?;
        if !self.is_p(",") {
            return Ok(first);
        }
        let mut v = vec![first];
        while self.eat_p(",") {
            v.push(self.assign()?);
        }
        Ok(Expr::Comma(v))
    }

    fn assign(&mut self) -> PResult<Expr> {
        self.enter()?;
        let r = self.assign_inner();
        self.leave();
        r
    }

    fn assign_inner(&mut self) -> PResult<Expr> {
        if let Some(arrow) = self.try_arrow()? {
            return Ok(arrow);
        }
        if let Tok::P(p) = self.peek() {
            if matches!(*p, "=" | "+=" | "-=" | "*=" | "/=" | "%=" | "**=" | "<<=" | ">>=" | ">>>=" | "&=" | "|=" | "^=" | "&&=" | "||=" | "??=") {
                return Err("assignment is not supported in Reel expressions".into());
            }
        }
        let cond = self.conditional()?;
        if self.is_p("=>") {
            return Err("arrow function parameters must be plain names".into());
        }
        Ok(cond)
    }

    /// `x => e` and `(a, b) => e` (expression bodies only)
    fn try_arrow(&mut self) -> PResult<Option<Expr>> {
        let start_pos = self.pos;
        let mut params: Vec<Rc<str>> = vec![];
        // offset (from start) of the "=>" token
        let arrow_off;
        match self.peek().clone() {
            Tok::Ident(name) if !RESERVED.contains(&name.as_str()) && matches!(self.peek_at(1), Tok::P("=>")) => {
                params.push(Rc::from(name.as_str()));
                arrow_off = 1;
            }
            Tok::P("(") => {
                let mut k = 1;
                if matches!(self.peek_at(k), Tok::P(")")) {
                    k += 1;
                } else {
                    loop {
                        match self.peek_at(k).clone() {
                            Tok::Ident(name) if !RESERVED.contains(&name.as_str()) => {
                                params.push(Rc::from(name.as_str()));
                                k += 1;
                            }
                            _ => return Ok(None),
                        }
                        match self.peek_at(k) {
                            Tok::P(",") => k += 1,
                            Tok::P(")") => {
                                k += 1;
                                break;
                            }
                            _ => return Ok(None),
                        }
                    }
                }
                if !matches!(self.peek_at(k), Tok::P("=>")) {
                    return Ok(None);
                }
                arrow_off = k;
            }
            _ => return Ok(None),
        }
        let src_start = self.toks[start_pos].start;
        self.pos = start_pos + arrow_off + 1;
        if self.is_p("{") {
            return Err("arrow functions with block bodies are not supported in Reel expressions".into());
        }
        let body = self.assign()?;
        let src_end = self.toks[self.pos - 1].end;
        Ok(Some(Expr::Arrow(params, Rc::new(body), Rc::from(&self.src[src_start..src_end]))))
    }

    fn conditional(&mut self) -> PResult<Expr> {
        let c = self.binary(1)?;
        if self.eat_p("?") {
            let a = self.assign()?;
            self.expect_p(":")?;
            let b = self.assign()?;
            return Ok(Expr::Cond(Box::new(c), Box::new(a), Box::new(b)));
        }
        Ok(c)
    }

    fn binop_info(&self) -> Option<(u8, Op)> {
        Some(match self.peek() {
            Tok::P(p) => match *p {
                "??" => (1, Op::L(Log::Nullish)),
                "||" => (2, Op::L(Log::Or)),
                "&&" => (3, Op::L(Log::And)),
                "|" => (4, Op::B(Bin::BitOr)),
                "^" => (5, Op::B(Bin::BitXor)),
                "&" => (6, Op::B(Bin::BitAnd)),
                "==" => (7, Op::B(Bin::Eq)),
                "!=" => (7, Op::B(Bin::Ne)),
                "===" => (7, Op::B(Bin::StrictEq)),
                "!==" => (7, Op::B(Bin::StrictNe)),
                "<" => (8, Op::B(Bin::Lt)),
                ">" => (8, Op::B(Bin::Gt)),
                "<=" => (8, Op::B(Bin::Le)),
                ">=" => (8, Op::B(Bin::Ge)),
                "<<" => (9, Op::B(Bin::Shl)),
                ">>" => (9, Op::B(Bin::Shr)),
                ">>>" => (9, Op::B(Bin::UShr)),
                "+" => (10, Op::B(Bin::Add)),
                "-" => (10, Op::B(Bin::Sub)),
                "*" => (11, Op::B(Bin::Mul)),
                "/" => (11, Op::B(Bin::Div)),
                "%" => (11, Op::B(Bin::Rem)),
                "**" => (12, Op::B(Bin::Exp)),
                _ => return None,
            },
            Tok::Ident(w) => match w.as_str() {
                "in" => (8, Op::B(Bin::In)),
                "instanceof" => return None,
                _ => return None,
            },
            _ => return None,
        })
    }

    fn binary(&mut self, min_prec: u8) -> PResult<Expr> {
        let mut left = self.unary()?;
        while let Some((prec, op)) = self.binop_info() {
            if prec < min_prec {
                break;
            }
            if prec == 12 && matches!(left, Expr::Un(..)) {
                return Err("Unary operator used immediately before exponentiation expression. Parenthesis must be used to disambiguate operator precedence".into());
            }
            self.pos += 1;
            // ** is right-associative; every other binary operator is left-associative
            let right = self.binary(if prec == 12 { prec } else { prec + 1 })?;
            left = match op {
                Op::B(b) => Expr::Bin(b, Box::new(left), Box::new(right)),
                Op::L(l) => Expr::Log(l, Box::new(left), Box::new(right)),
            };
        }
        Ok(left)
    }

    fn unary(&mut self) -> PResult<Expr> {
        self.unary_inner()
    }

    fn unary_inner(&mut self) -> PResult<Expr> {
        let u = match self.peek() {
            Tok::P("-") => Some(Un::Neg),
            Tok::P("+") => Some(Un::Plus),
            Tok::P("!") => Some(Un::Not),
            Tok::P("~") => Some(Un::BitNot),
            Tok::Ident(w) if w == "typeof" => Some(Un::Typeof),
            Tok::Ident(w) if w == "void" => Some(Un::Void),
            _ => None,
        };
        if let Some(u) = u {
            self.pos += 1;
            let e = self.unary()?;
            return Ok(Expr::Un(u, Box::new(e)));
        }
        match self.peek() {
            Tok::P("++") | Tok::P("--") if !matches!(self.peek_at(1), Tok::Ident(_)) => return Err("Invalid left-hand side expression in prefix operation".into()),
            Tok::P("++") | Tok::P("--") => return Err("increment and decrement (++ --) are not supported in Reel expressions".into()),
            Tok::Ident(w) if w == "delete" => return Err("delete is not supported in Reel expressions".into()),
            Tok::Ident(w) if w == "new" => return Err("new is not supported in Reel expressions".into()),
            Tok::Ident(w) if w == "function" => return Err("function is not supported in Reel expressions (use an arrow function)".into()),
            Tok::Ident(w) if w == "this" => return Err("this is not supported in Reel expressions".into()),
            Tok::Ident(w) if w == "await" || w == "yield" => return Err(format!("{} is not supported in Reel expressions", w)),
            _ => {}
        }
        self.postfix()
    }

    fn postfix(&mut self) -> PResult<Expr> {
        let mut e = self.primary()?;
        loop {
            if self.eat_p(".") {
                let name = self.prop_name()?;
                e = Expr::Member(Box::new(e), name, false);
            } else if self.is_p("?.") {
                self.pos += 1;
                if self.eat_p("(") {
                    let args = self.args()?;
                    e = Expr::Call(Box::new(e), args, true);
                } else if self.eat_p("[") {
                    let idx = self.expression()?;
                    self.expect_p("]")?;
                    e = Expr::Index(Box::new(e), Box::new(idx), true);
                } else {
                    let name = self.prop_name()?;
                    e = Expr::Member(Box::new(e), name, true);
                }
            } else if self.eat_p("[") {
                let idx = self.expression()?;
                self.expect_p("]")?;
                e = Expr::Index(Box::new(e), Box::new(idx), false);
            } else if self.eat_p("(") {
                let args = self.args()?;
                e = Expr::Call(Box::new(e), args, false);
            } else if matches!(self.peek(), Tok::Tmpl(..)) {
                return Err("tagged templates are not supported in Reel expressions".into());
            } else {
                break;
            }
        }
        Ok(e)
    }

    fn prop_name(&mut self) -> PResult<Rc<str>> {
        match self.peek().clone() {
            Tok::Ident(n) => {
                self.pos += 1;
                Ok(Rc::from(n.as_str()))
            }
            _ => Err(self.unexpected()),
        }
    }

    fn args(&mut self) -> PResult<Vec<Expr>> {
        let mut v = vec![];
        if self.eat_p(")") {
            return Ok(v);
        }
        loop {
            if self.is_p("...") {
                return Err("spread arguments are not supported in Reel expressions (spread works in array literals)".into());
            }
            v.push(self.assign()?);
            if self.eat_p(")") {
                return Ok(v);
            }
            if !self.eat_p(",") {
                return Err(if matches!(self.peek(), Tok::End) { "missing ) after argument list".into() } else { self.unexpected() });
            }
        }
    }

    fn primary(&mut self) -> PResult<Expr> {
        let t = self.peek().clone();
        match t {
            Tok::Num(n) => {
                self.pos += 1;
                Ok(Expr::Lit(Value::Num(n)))
            }
            Tok::Regex => Err("regular expression literals are not supported in Reel expressions".into()),
            Tok::Str(s) => {
                self.pos += 1;
                Ok(Expr::Lit(Value::Str(Rc::from(s.as_str()))))
            }
            Tok::Tmpl(parts, srcs) => {
                self.pos += 1;
                let mut exprs = vec![];
                for s in &srcs {
                    exprs.push(parse_at_depth(s, self.depth + 1)?);
                }
                Ok(Expr::Template(parts.iter().map(|p| Rc::from(p.as_str())).collect(), exprs))
            }
            Tok::Ident(w) => match w.as_str() {
                "true" => { self.pos += 1; Ok(Expr::Lit(Value::Bool(true))) }
                "false" => { self.pos += 1; Ok(Expr::Lit(Value::Bool(false))) }
                "null" => { self.pos += 1; Ok(Expr::Lit(Value::Null)) }
                _ if RESERVED.contains(&w.as_str()) => Err(self.unexpected()),
                _ => { self.pos += 1; Ok(Expr::Ident(Rc::from(w.as_str()))) }
            },
            Tok::P("(") => {
                self.pos += 1;
                let e = self.expression()?;
                self.expect_p(")")?;
                Ok(Expr::Group(Box::new(e)))
            }
            Tok::P("[") => {
                self.pos += 1;
                let mut items = vec![];
                while !self.is_p("]") {
                    if self.eat_p(",") {
                        return Err("array holes are not supported in Reel expressions".into());
                    }
                    let spread = self.eat_p("...");
                    items.push((spread, self.assign()?));
                    if !self.is_p("]") {
                        self.expect_p(",")?;
                    }
                }
                self.pos += 1;
                Ok(Expr::Array(items))
            }
            Tok::P("{") => {
                self.pos += 1;
                let mut props = vec![];
                while !self.is_p("}") {
                    let key: Rc<str> = match self.peek().clone() {
                        Tok::Ident(n) => { self.pos += 1; Rc::from(n.as_str()) }
                        Tok::Str(s) => { self.pos += 1; Rc::from(s.as_str()) }
                        Tok::Num(n) => { self.pos += 1; Rc::from(crate::value::num_to_string(n).as_str()) }
                        Tok::P("[") => return Err("computed property keys are not supported in Reel expressions".into()),
                        Tok::P("...") => return Err("object spread is not supported in Reel expressions".into()),
                        _ => return Err(self.unexpected()),
                    };
                    let value = if self.eat_p(":") {
                        self.assign()?
                    } else if self.is_p(",") || self.is_p("}") {
                        Expr::Ident(key.clone())
                    } else {
                        return Err(if self.is_p("(") { "object methods are not supported in Reel expressions".into() } else { self.unexpected() });
                    };
                    if &*key != "__proto__" {
                        props.push((key, value));
                    }
                    if !self.is_p("}") {
                        self.expect_p(",")?;
                    }
                }
                self.pos += 1;
                Ok(Expr::Object(props))
            }
            _ => Err(self.unexpected()),
        }
    }
}

#[derive(Clone, Copy)]
enum Op {
    B(Bin),
    L(Log),
}
