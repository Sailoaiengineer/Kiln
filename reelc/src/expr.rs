//! Parser for the JavaScript expression subset Reel accepts in {braces}. Produces an AST that
//! eval.rs evaluates with JS semantics. Anything outside the subset is an error that names it.
//! The lexer works on bytes of the source: identifiers and template pieces are slices of it.
use crate::value::{JsStr, Value};
use std::borrow::Cow;
use std::cell::Cell;
use std::rc::Rc;

#[derive(Clone, Debug, PartialEq)]
enum Tok<'a> {
    /// a regular expression literal (not supported; lexed so its errors match V8's)
    Regex,
    Num(f64),
    /// cooked string value
    Str(JsStr),
    /// cooked string parts and the source of each ${...}
    Tmpl(Vec<Rc<str>>, Vec<&'a str>),
    Ident(&'a str),
    P(&'static str),
    End,
}

#[derive(Clone, Debug)]
struct Token<'a> {
    tok: Tok<'a>,
    start: usize,
    end: usize,
}

/// longest punctuators first within each first byte (the first match is the longest)
const PUNCT: &[&str] = &[
    ">>>=", "...", "===", "!==", ">>>", "**=", "<<=", ">>=", "&&=", "||=", "??=", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<", ">>", "(", ")", "[", "]", "{", "}", ",", ".", ";", ":", "?", "+", "-", "*", "/", "%", "<", ">", "!", "~", "&", "|", "^", "=",
];

fn is_reserved(w: &str) -> bool {
    matches!(
        w,
        "break" | "case" | "catch" | "class" | "const" | "continue" | "debugger" | "default" | "do" | "else" | "export" | "extends" | "finally" | "for" | "function" | "if" | "import" | "return" | "super" | "switch" | "throw" | "try" | "var" | "while" | "with" | "yield" | "let" | "static" | "enum" | "await" | "implements" | "package" | "protected" | "interface" | "private" | "public" | "new" | "this" | "in" | "instanceof" | "typeof" | "void" | "delete" | "null" | "true" | "false"
    )
}

pub type PResult<T> = Result<T, String>;


fn is_id_start(c: char) -> bool {
    c == '_' || c == '$' || c.is_ascii_alphabetic() || (!c.is_ascii() && c.is_alphabetic())
}
fn is_id_part(c: char) -> bool {
    is_id_start(c) || c.is_ascii_digit() || (!c.is_ascii() && c.is_alphanumeric())
}

/// the char starting at byte `i` (None at the end)
fn char_at(src: &str, i: usize) -> Option<char> {
    src.get(i..)?.chars().next()
}

/// Index just past the `}` that closes a `${` whose expression starts at `i` (nested strings,
/// templates and braces are skipped).
fn template_expr_end(b: &[u8], i: usize) -> PResult<usize> {
    template_expr_end_at(b, i, 0)
}

fn template_expr_end_at(b: &[u8], mut i: usize, nest: usize) -> PResult<usize> {
    if nest > MAX_PARSE_DEPTH {
        return Err("expression is nested too deeply".into());
    }
    let mut depth = 0usize;
    while i < b.len() {
        match b[i] {
            b'}' if depth == 0 => return Ok(i),
            b'{' => depth += 1,
            b'}' => depth -= 1,
            q @ (b'\'' | b'"') => {
                i += 1;
                while i < b.len() && b[i] != q {
                    if b[i] == b'\\' {
                        i += 1;
                    }
                    i += 1;
                }
            }
            b'`' => {
                i += 1;
                while i < b.len() && b[i] != b'`' {
                    if b[i] == b'\\' {
                        i += 1;
                    } else if b[i] == b'$' && b.get(i + 1) == Some(&b'{') {
                        i = template_expr_end_at(b, i + 2, nest + 1)?;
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

/// The punctuator starting at byte i, longest match.
fn punct_at(b: &[u8], i: usize) -> Option<&'static str> {
    PUNCT.iter().copied().find(|p| p.as_bytes()[0] == b[i] && b[i..].starts_with(p.as_bytes()))
}

/// The tokens of src up to the first lexical error, which is returned with them. The token list then
/// ends at the error, so that the parser can still report an earlier syntax error first (as V8 does).
fn lex(src: &str) -> (Vec<Token<'_>>, Option<String>) {
    let mut out: Vec<Token> = Vec::with_capacity(src.len() / 3 + 2);
    let mut at = 0;
    let err = lex_into(src, &mut out, &mut at).err();
    let end = if err.is_some() { at } else { src.len() };
    out.push(Token { tok: Tok::End, start: end, end });
    (out, err)
}

fn lex_into<'a>(src: &'a str, out: &mut Vec<Token<'a>>, at: &mut usize) -> PResult<()> {
    let b = src.as_bytes();
    let n = b.len();
    let mut i = 0;
    while i < n {
        *at = i;
        let c = b[i];
        let ch = if c < 0x80 { c as char } else { char_at(src, i).unwrap_or('\u{FFFD}') };
        if crate::regex::is_ws(ch) {
            i += ch.len_utf8();
            continue;
        }
        if c == b'/' && b.get(i + 1) == Some(&b'*') {
            let close = b[i + 2..].windows(2).position(|w| w == b"*/");
            i = close.map(|j| i + 2 + j + 2).ok_or("Invalid or unexpected token")?;
            continue;
        }
        if c == b'/' && b.get(i + 1) == Some(&b'/') {
            return Err("comments (//) are not supported in Reel expressions".into());
        }
        let start = i;
        let tok = if is_id_start(ch) {
            let mut j = i + ch.len_utf8();
            while let Some(d) = char_at(src, j) {
                if !is_id_part(d) {
                    break;
                }
                j += d.len_utf8();
            }
            i = j;
            Tok::Ident(&src[start..j])
        } else if c.is_ascii_digit() || (c == b'.' && b.get(i + 1).is_some_and(|d| d.is_ascii_digit())) {
            let (v, j) = lex_number(src, i)?;
            i = j;
            Tok::Num(v)
        } else if c == b'\'' || c == b'"' {
            let (v, j) = lex_string(src, i + 1, c)?;
            i = j;
            Tok::Str(v)
        } else if c == b'`' {
            let (parts, exprs, j) = lex_template(src, i + 1)?;
            i = j;
            Tok::Tmpl(parts, exprs)
        } else if c == b'/' && regex_allowed(out.last().map(|t: &Token| &t.tok)) {
            let j = lex_regex(src, i)?;
            i = j;
            Tok::Regex
        } else {
            match punct_at(b, i) {
                Some("?.") if b.get(i + 2).is_some_and(|d| d.is_ascii_digit()) => {
                    i += 1;
                    Tok::P("?")
                }
                Some(p) => {
                    i += p.len();
                    Tok::P(p)
                }
                None => return Err(if c == b'#' || c == b'@' { "Invalid or unexpected token".into() } else { format!("Invalid or unexpected token '{}'", ch) }),
            }
        };
        out.push(Token { tok, start, end: i });
    }
    Ok(())
}

/// A `/` starts a regular expression where an operand is expected, else it divides.
fn regex_allowed(prev: Option<&Tok>) -> bool {
    match prev {
        None => true,
        Some(Tok::P(p)) => !matches!(*p, ")" | "]" | "}"),
        Some(Tok::Ident(w)) => matches!(*w, "typeof" | "void" | "in" | "instanceof" | "return" | "case" | "delete" | "new" | "of" | "yield" | "await" | "else" | "do" | "throw"),
        Some(_) => false,
    }
}

/// Index past a regular expression literal starting at b[i] == '/'. Flags are checked as V8 checks them.
fn lex_regex(src: &str, i: usize) -> PResult<usize> {
    let b = src.as_bytes();
    let mut j = i + 1;
    let mut in_class = false;
    loop {
        match b.get(j) {
            None | Some(b'\n') | Some(b'\r') => return Err("Invalid regular expression: missing /".into()),
            Some(b'\\') => j += 2,
            Some(b'[') => {
                in_class = true;
                j += 1;
            }
            Some(b']') => {
                in_class = false;
                j += 1;
            }
            Some(b'/') if !in_class => break,
            Some(_) => j += 1,
        }
    }
    j += 1;
    let fs = j;
    while let Some(d) = char_at(src, j) {
        if !is_id_part(d) {
            break;
        }
        j += d.len_utf8();
    }
    let mut seen = String::new();
    for f in src[fs..j].chars() {
        if !"dgimsuyv".contains(f) || seen.contains(f) {
            return Err("Invalid regular expression flags".into());
        }
        seen.push(f);
    }
    Ok(j)
}

fn lex_number(src: &str, i: usize) -> PResult<(f64, usize)> {
    let b = src.as_bytes();
    let n = b.len();
    let mut j = i;
    let radix = if b[i] == b'0' {
        match b.get(i + 1) {
            Some(b'x' | b'X') => 16,
            Some(b'o' | b'O') => 8,
            Some(b'b' | b'B') => 2,
            _ => 0,
        }
    } else {
        0
    };
    if radix != 0 {
        j += 2;
        let st = j;
        while j < n && ((b[j] as char).is_digit(radix) || b[j] == b'_') {
            j += 1;
        }
        if j == st || char_at(src, j).is_some_and(is_id_part) {
            return Err("Invalid or unexpected token".into());
        }
        let v = b[st..j].iter().filter(|c| **c != b'_').fold(0f64, |a, c| a * radix as f64 + (*c as char).to_digit(radix).unwrap() as f64);
        return Ok((v, j));
    }
    let mut has_us = false;
    while j < n && (b[j].is_ascii_digit() || b[j] == b'_') {
        has_us |= b[j] == b'_';
        j += 1;
    }
    if j < n && b[j] == b'.' {
        j += 1;
        while j < n && (b[j].is_ascii_digit() || b[j] == b'_') {
            has_us |= b[j] == b'_';
            j += 1;
        }
    }
    if j < n && (b[j] == b'e' || b[j] == b'E') {
        let mut k = j + 1;
        if k < n && (b[k] == b'+' || b[k] == b'-') {
            k += 1;
        }
        let st = k;
        while k < n && b[k].is_ascii_digit() {
            k += 1;
        }
        if k == st {
            return Err("Invalid or unexpected token".into());
        }
        j = k;
    }
    if char_at(src, j).is_some_and(is_id_start) {
        return Err("Invalid or unexpected token".into());
    }
    let text: Cow<str> = if has_us { Cow::Owned(src[i..j].chars().filter(|c| *c != '_').collect()) } else { Cow::Borrowed(&src[i..j]) };
    // legacy octal (017) in sloppy mode
    if text.len() > 1 && text.starts_with('0') && text.bytes().all(|c| c.is_ascii_digit()) && text.bytes().all(|c| c < b'8') {
        let v = text.bytes().fold(0f64, |a, c| a * 8.0 + (c - b'0') as f64);
        return Ok((v, j));
    }
    // plain integers of up to 15 digits are exact
    if text.len() <= 15 && text.bytes().all(|c| c.is_ascii_digit()) {
        let v = text.bytes().fold(0u64, |a, c| a * 10 + (c - b'0') as u64);
        return Ok((v as f64, j));
    }
    let v: f64 = if text.starts_with('.') { format!("0{}", text).parse().unwrap_or(f64::NAN) } else { text.parse().unwrap_or(f64::NAN) };
    Ok((v, j))
}

/// The `count` chars starting at byte `from`: (text, byte index after them); None when fewer remain.
fn take_chars(src: &str, from: usize, count: usize) -> Option<(&str, usize)> {
    let rest = src.get(from..)?;
    let mut end = 0;
    for _ in 0..count {
        end += rest[end..].chars().next()?.len_utf8();
    }
    Some((&rest[..end], from + end))
}

/// Reads an escape sequence whose backslash is before byte i; returns the next byte index.
fn lex_escape(src: &str, i: usize, out: &mut Vec<u16>) -> PResult<usize> {
    let c = char_at(src, i).ok_or("Invalid or unexpected token")?;
    let simple = match c {
        'n' => Some(10u16),
        'r' => Some(13),
        't' => Some(9),
        'b' => Some(8),
        'f' => Some(12),
        'v' => Some(11),
        _ => None,
    };
    let b = src.as_bytes();
    if let Some(u) = simple {
        out.push(u);
        return Ok(i + 1);
    }
    match c {
        '\r' => Ok(if b.get(i + 1) == Some(&b'\n') { i + 2 } else { i + 1 }),
        '\n' | '\u{2028}' | '\u{2029}' => Ok(i + c.len_utf8()),
        '0' if !b.get(i + 1).is_some_and(|d| d.is_ascii_digit()) => {
            out.push(0);
            Ok(i + 1)
        }
        '1'..='9' | '0' => Err("Octal escape sequences are not supported in Reel expressions".into()),
        'x' => {
            let (h, end) = take_chars(src, i + 1, 2).ok_or("Invalid hexadecimal escape sequence")?;
            let v = u16::from_str_radix(h, 16).map_err(|_| "Invalid hexadecimal escape sequence".to_string())?;
            out.push(v);
            Ok(end)
        }
        'u' => {
            if b.get(i + 1) == Some(&b'{') {
                let close = b[i + 2..].iter().position(|c| *c == b'}').map(|p| i + 2 + p).ok_or("Invalid Unicode escape sequence")?;
                let cp = u32::from_str_radix(&src[i + 2..close], 16).ok().filter(|v| *v <= 0x10FFFF).ok_or("Invalid Unicode escape sequence")?;
                let mut buf = [0u16; 2];
                out.extend_from_slice(char::from_u32(cp).unwrap_or('\u{FFFD}').encode_utf16(&mut buf));
                Ok(close + 1)
            } else {
                let (h, end) = take_chars(src, i + 1, 4).ok_or("Invalid Unicode escape sequence")?;
                let v = u16::from_str_radix(h, 16).map_err(|_| "Invalid Unicode escape sequence".to_string())?;
                out.push(v);
                Ok(end)
            }
        }
        other => {
            let mut buf = [0u16; 2];
            out.extend_from_slice(other.encode_utf16(&mut buf));
            Ok(i + other.len_utf8())
        }
    }
}

/// A string literal whose opening quote is before byte i (q is the quote byte).
fn lex_string(src: &str, i: usize, q: u8) -> PResult<(JsStr, usize)> {
    let b = src.as_bytes();
    let n = b.len();
    // no escapes or newlines: the value is the source text
    let mut j = i;
    while j < n && b[j] != q && b[j] != b'\\' && b[j] != b'\n' {
        j += 1;
    }
    if j < n && b[j] == q {
        return Ok((JsStr::from(&src[i..j]), j + 1));
    }
    let mut units: Vec<u16> = vec![];
    let mut k = i;
    while k < n && b[k] != q {
        match b[k] {
            b'\\' => k = lex_escape(src, k + 1, &mut units)?,
            b'\n' => return Err("Invalid or unexpected token".into()),
            _ => {
                let c = char_at(src, k).unwrap_or('\u{FFFD}');
                let mut buf = [0u16; 2];
                units.extend_from_slice(c.encode_utf16(&mut buf));
                k += c.len_utf8();
            }
        }
    }
    if k >= n {
        return Err("Invalid or unexpected token".into());
    }
    Ok((JsStr::from(units_to_string(&units)), k + 1))
}

fn units_to_string(u: &[u16]) -> String {
    crate::value::from_utf16(u)
}

fn lex_template(src: &str, i: usize) -> PResult<(Vec<Rc<str>>, Vec<&str>, usize)> {
    let b = src.as_bytes();
    let n = b.len();
    let mut parts = vec![];
    let mut exprs = vec![];
    let mut units: Vec<u16> = vec![];
    let mut k = i;
    loop {
        if k >= n {
            return Err("Unterminated template literal".into());
        }
        match b[k] {
            b'`' => {
                parts.push(Rc::from(units_to_string(&units).as_str()));
                return Ok((parts, exprs, k + 1));
            }
            b'\\' => k = lex_escape(src, k + 1, &mut units)?,
            b'$' if b.get(k + 1) == Some(&b'{') => {
                parts.push(Rc::from(units_to_string(&units).as_str()));
                units.clear();
                let end = template_expr_end(b, k + 2)?;
                exprs.push(&src[k + 2..end]);
                k = end + 1;
            }
            _ => {
                let c = char_at(src, k).unwrap_or('\u{FFFD}');
                let mut buf = [0u16; 2];
                units.extend_from_slice(c.encode_utf16(&mut buf));
                k += c.len_utf8();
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
    /// `--f()`: the call runs, then the operator fails (see PrefixTarget)
    PrefixCall(Box<Expr>),
}

/// Moves a boxed child out of its box, leaving a leaf behind
fn take_child(b: &mut Box<Expr>, out: &mut Vec<Expr>) {
    out.push(std::mem::replace(&mut **b, Expr::Lit(Value::Undef)));
}

impl Expr {
    /// Moves the direct children into `out`, leaving leaves behind
    fn detach(&mut self, out: &mut Vec<Expr>) {
        match self {
            Expr::Lit(_) | Expr::Ident(_) | Expr::Arrow(..) => {}
            Expr::Template(_, xs) | Expr::Comma(xs) => out.append(xs),
            Expr::Array(items) => out.extend(items.drain(..).map(|(_, e)| e)),
            Expr::Object(props) => out.extend(props.drain(..).map(|(_, e)| e)),
            Expr::Un(_, x) | Expr::Member(x, _, _) | Expr::Group(x) | Expr::PrefixCall(x) => take_child(x, out),
            Expr::Bin(_, a, b) | Expr::Log(_, a, b) | Expr::Index(a, b, _) => {
                take_child(a, out);
                take_child(b, out);
            }
            Expr::Cond(a, b, c) => {
                take_child(a, out);
                take_child(b, out);
                take_child(c, out);
            }
            Expr::Call(f, args, _) => {
                take_child(f, out);
                out.append(args);
            }
        }
    }
}

/// A long chain (a + b + ... with thousands of terms) is a tree as deep as the chain: freeing it recursively would
/// overflow the stack, so the children are freed from a loop.
impl Drop for Expr {
    #[inline]
    fn drop(&mut self) {
        // only a node with a compound child can head a deep tree; a leaf or a node of leaves is freed as usual
        if self.has_compound_child() {
            free_children(self);
        }
    }
}

impl Expr {
    fn has_compound_child(&self) -> bool {
        let compound = |e: &Expr| !matches!(e, Expr::Lit(_) | Expr::Ident(_));
        match self {
            Expr::Lit(_) | Expr::Ident(_) | Expr::Arrow(..) => false,
            Expr::Un(_, x) | Expr::Member(x, _, _) | Expr::Group(x) | Expr::PrefixCall(x) => compound(x),
            Expr::Bin(_, a, b) | Expr::Log(_, a, b) | Expr::Index(a, b, _) => compound(a) || compound(b),
            Expr::Cond(a, b, c) => compound(a) || compound(b) || compound(c),
            Expr::Call(f, args, _) => compound(f) || args.iter().any(compound),
            Expr::Template(_, xs) | Expr::Comma(xs) => xs.iter().any(compound),
            Expr::Array(items) => items.iter().any(|(_, e)| compound(e)),
            Expr::Object(props) => props.iter().any(|(_, e)| compound(e)),
        }
    }
}

#[inline(never)]
fn free_children(e: &mut Expr) {
    let mut todo = Vec::new();
    e.detach(&mut todo);
    while let Some(mut e) = todo.pop() {
        e.detach(&mut todo);
    }
}

const INVALID_PREFIX: &str = "Invalid left-hand side expression in prefix operation";

/// What a `++`/`--` operand that is not a plain name does: a call is evaluated and then fails at
/// run time (V8 web-compat), a member is a valid target this subset does not assign, else it is an
/// early SyntaxError.
enum PrefixTarget {
    Runtime,
    Member,
    Invalid,
}

/// true when an optional `?.` link is in the chain (such a chain is never a valid target)
fn has_optional(e: &Expr) -> bool {
    match e {
        Expr::Member(o, _, opt) | Expr::Index(o, _, opt) => *opt || has_optional(o),
        Expr::Call(c, _, opt) => *opt || has_optional(c),
        _ => false,
    }
}

fn prefix_target(e: &Expr) -> PrefixTarget {
    if has_optional(e) {
        return PrefixTarget::Invalid;
    }
    match e {
        Expr::Call(..) => PrefixTarget::Runtime,
        Expr::Member(..) | Expr::Index(..) | Expr::Ident(_) => PrefixTarget::Member,
        Expr::Group(inner) if has_optional(inner) => PrefixTarget::Invalid,
        Expr::Group(inner) => prefix_target(inner),
        _ => PrefixTarget::Invalid,
    }
}

pub struct Parser<'a> {
    src: &'a str,
    toks: Vec<Token<'a>>,
    pos: usize,
    depth: usize,
    /// the furthest token index looked at
    reached: Cell<usize>,
}

const MAX_PARSE_DEPTH: usize = 200;

pub fn parse_expression(src: &str) -> PResult<Expr> {
    if let Some(e) = fast_parse(src) {
        return Ok(e);
    }
    parse_at_depth(src, 0)
}

/// The commonest forms without the lexer: an operand (a name, a.b.c, a plain integer, a plain
/// string) or two operands with one of + - * / %, spaces only between tokens. Anything else is None
/// and takes the full parser, which gives the same tree for these forms.
fn fast_parse(src: &str) -> Option<Expr> {
    let b = src.as_bytes();
    let mut i = skip_spaces(b, 0);
    let first = fast_operand(src, &mut i)?;
    i = skip_spaces(b, i);
    if i == b.len() {
        return Some(first);
    }
    let op = match b[i] {
        b'+' => Bin::Add,
        b'-' => Bin::Sub,
        b'*' => Bin::Mul,
        b'/' => Bin::Div,
        b'%' => Bin::Rem,
        _ => return None,
    };
    i = skip_spaces(b, i + 1);
    let second = fast_operand(src, &mut i)?;
    if skip_spaces(b, i) != b.len() {
        return None;
    }
    Some(Expr::Bin(op, Box::new(first), Box::new(second)))
}

fn skip_spaces(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && b[i] == b' ' {
        i += 1;
    }
    i
}

fn is_ascii_id_part(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_' || c == b'$'
}

fn fast_operand(src: &str, i: &mut usize) -> Option<Expr> {
    let b = src.as_bytes();
    let c = *b.get(*i)?;
    if c.is_ascii_digit() {
        let st = *i;
        let mut j = st;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        // leading zeros (legacy octal), long digit runs and any suffix take the full lexer
        if j - st > 15 || (b[st] == b'0' && j - st > 1) || b.get(j).is_some_and(|d| *d == b'.' || is_ascii_id_part(*d)) {
            return None;
        }
        *i = j;
        let v = b[st..j].iter().fold(0u64, |a, d| a * 10 + (d - b'0') as u64);
        return Some(Expr::Lit(Value::Num(v as f64)));
    }
    if c == b'\'' || c == b'"' {
        let st = *i + 1;
        let mut j = st;
        while j < b.len() && b[j] != c && b[j] != b'\\' && b[j] != b'\n' {
            j += 1;
        }
        if b.get(j) != Some(&c) {
            return None;
        }
        *i = j + 1;
        return Some(Expr::Lit(Value::Str(JsStr::from(&src[st..j]))));
    }
    if !(c.is_ascii_alphabetic() || c == b'_' || c == b'$') {
        return None;
    }
    let st = *i;
    let mut j = st;
    while j < b.len() && is_ascii_id_part(b[j]) {
        j += 1;
    }
    let first = &src[st..j];
    if is_reserved(first) || matches!(first, "typeof" | "void" | "delete" | "in" | "instanceof" | "true" | "false" | "null") {
        return None;
    }
    let mut e = Expr::Ident(crate::eval::intern(first));
    *i = j;
    while b.get(*i) == Some(&b'.') {
        let st = *i + 1;
        if !b.get(st).is_some_and(|d| d.is_ascii_alphabetic() || *d == b'_' || *d == b'$') {
            return None;
        }
        let mut j = st;
        while j < b.len() && is_ascii_id_part(b[j]) {
            j += 1;
        }
        e = Expr::Member(Box::new(e), Rc::from(&src[st..j]), false);
        *i = j;
    }
    Some(e)
}

fn parse_at_depth(src: &str, depth: usize) -> PResult<Expr> {
    let (toks, lex_err) = lex(src);
    let end = toks.len() - 1;
    let mut p = Parser { src, toks, pos: 0, depth, reached: Cell::new(0) };
    let parsed = p.expression().and_then(|e| match &p.toks[p.pos].tok {
        Tok::End => Ok(e),
        _ => Err(p.unexpected()),
    });
    match (parsed, lex_err) {
        (Ok(e), None) => Ok(e),
        // the parser needed the text where the lexer stopped (or got that far): the lexical error
        (_, Some(m)) if p.reached.get() >= end => Err(m),
        (Ok(_), Some(m)) => Err(m),
        (Err(e), _) => Err(e),
    }
}

fn describe(t: &Tok) -> String {
    match t {
        Tok::Regex => "regular expression literals are not supported in Reel expressions".into(),
        Tok::Num(_) => "Unexpected number".into(),
        Tok::Str(_) => "Unexpected string".into(),
        Tok::Tmpl(..) => "Unexpected template string".into(),
        Tok::Ident(n) if is_reserved(n) => format!("Unexpected token '{}'", n),
        Tok::Ident(n) => format!("Unexpected identifier '{}'", n),
        Tok::P(p) => format!("Unexpected token '{}'", p),
        // the expression sits inside "return (...)", so the input ends at that closing parenthesis
        Tok::End => "Unexpected token ')'".into(),
    }
}

impl<'a> Parser<'a> {
    fn peek(&self) -> &Tok<'a> {
        self.reached.set(self.reached.get().max(self.pos));
        &self.toks[self.pos].tok
    }
    fn peek_at(&self, n: usize) -> &Tok<'a> {
        let i = (self.pos + n).min(self.toks.len() - 1);
        self.reached.set(self.reached.get().max(i));
        &self.toks[i].tok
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
        if crate::stack::exhausted() {
            return Err(crate::stack::OVERFLOW.into());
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
        match *self.peek() {
            Tok::Ident(name) if !is_reserved(name) && matches!(self.peek_at(1), Tok::P("=>")) => {
                params.push(crate::eval::intern(name));
                arrow_off = 1;
            }
            Tok::P("(") => {
                let mut k = 1;
                if matches!(self.peek_at(k), Tok::P(")")) {
                    k += 1;
                } else {
                    loop {
                        match *self.peek_at(k) {
                            Tok::Ident(name) if !is_reserved(name) => {
                                params.push(crate::eval::intern(name));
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
            Tok::Ident("in") => (8, Op::B(Bin::In)),
            _ => return None,
        })
    }

    fn binary(&mut self, min_prec: u8) -> PResult<Expr> {
        if crate::stack::exhausted() {
            return Err(crate::stack::OVERFLOW.into());
        }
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
        if crate::stack::exhausted() {
            return Err(crate::stack::OVERFLOW.into());
        }
        let u = match self.peek() {
            Tok::P("-") => Some(Un::Neg),
            Tok::P("+") => Some(Un::Plus),
            Tok::P("!") => Some(Un::Not),
            Tok::P("~") => Some(Un::BitNot),
            Tok::Ident("typeof") => Some(Un::Typeof),
            Tok::Ident("void") => Some(Un::Void),
            _ => None,
        };
        if let Some(u) = u {
            self.pos += 1;
            let e = self.unary()?;
            return Ok(Expr::Un(u, Box::new(e)));
        }
        match self.peek() {
            Tok::P("++" | "--") => {
                if matches!(self.peek_at(1), Tok::Ident(_)) {
                    return Err("increment and decrement (++ --) are not supported in Reel expressions".into());
                }
                self.pos += 1;
                // the operand is an UnaryExpression, which is never a valid target
                if matches!(self.peek(), Tok::P("-" | "+" | "!" | "~" | "++" | "--") | Tok::Ident("typeof" | "void" | "delete")) {
                    return Err(INVALID_PREFIX.into());
                }
                let e = self.postfix()?;
                return match prefix_target(&e) {
                    PrefixTarget::Runtime => Ok(Expr::PrefixCall(Box::new(e))),
                    PrefixTarget::Member => Err("increment and decrement (++ --) are not supported in Reel expressions".into()),
                    PrefixTarget::Invalid => Err(INVALID_PREFIX.into()),
                };
            }
            Tok::Ident("delete") => return Err("delete is not supported in Reel expressions".into()),
            Tok::Ident("new") => return Err("new is not supported in Reel expressions".into()),
            Tok::Ident("function") => return Err("function is not supported in Reel expressions (use an arrow function)".into()),
            Tok::Ident("this") => return Err("this is not supported in Reel expressions".into()),
            Tok::Ident(w @ ("await" | "yield")) => return Err(format!("{} is not supported in Reel expressions", w)),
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
        match *self.peek() {
            Tok::Ident(n) => {
                self.pos += 1;
                Ok(Rc::from(n))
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
        match self.peek() {
            Tok::Num(n) => {
                let n = *n;
                self.pos += 1;
                Ok(Expr::Lit(Value::Num(n)))
            }
            Tok::Regex => Err("regular expression literals are not supported in Reel expressions".into()),
            Tok::Str(s) => {
                let s = s.clone();
                self.pos += 1;
                Ok(Expr::Lit(Value::Str(s)))
            }
            Tok::Tmpl(parts, srcs) => {
                let (parts, srcs) = (parts.clone(), srcs.clone());
                self.pos += 1;
                let mut exprs = vec![];
                for s in srcs {
                    exprs.push(parse_at_depth(s, self.depth + 1)?);
                }
                Ok(Expr::Template(parts, exprs))
            }
            Tok::Ident(w) => {
                let w = *w;
                match w {
                    "true" => { self.pos += 1; Ok(Expr::Lit(Value::Bool(true))) }
                    "false" => { self.pos += 1; Ok(Expr::Lit(Value::Bool(false))) }
                    "null" => { self.pos += 1; Ok(Expr::Lit(Value::Null)) }
                    _ if is_reserved(w) => Err(self.unexpected()),
                    _ => { self.pos += 1; Ok(Expr::Ident(crate::eval::intern(w))) }
                }
            }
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
                        Tok::Ident(n) => { self.pos += 1; Rc::from(n) }
                        Tok::Str(s) => { self.pos += 1; Rc::from(&*s) }
                        Tok::Num(n) => { self.pos += 1; Rc::from(crate::value::num_to_string(n).as_str()) }
                        Tok::P("[") => return Err("computed property keys are not supported in Reel expressions".into()),
                        Tok::P("...") => return Err("object spread is not supported in Reel expressions".into()),
                        _ => return Err(self.unexpected()),
                    };
                    let value = if self.eat_p(":") {
                        self.assign()?
                    } else if self.is_p(",") || self.is_p("}") {
                        Expr::Ident(crate::eval::intern(&key))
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
