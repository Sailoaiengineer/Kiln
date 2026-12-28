//! JSON.parse (V8 wording for its errors) and JSON.stringify for Reel data and expressions.
//! The parser reads the bytes of the text; error positions are counted the way V8 counts them
//! (UTF-16 units, lines and columns) only when an error is reported.
use crate::eval::{Ex, R};
use crate::value::*;
use std::cell::RefCell;
use std::rc::Rc;

const MAX_DEPTH: usize = 200;

struct P<'a> {
    t: &'a str,
    b: &'a [u8],
    i: usize,
    depth: usize,
}

/// position in UTF-16 units of byte index i, as V8 reports it
fn units_before(t: &str, i: usize) -> usize {
    t[..i].chars().map(|c| c.len_utf16()).sum()
}

fn fail_at(t: &str, i: usize, what: &str) -> String {
    let pos = units_before(t, i);
    let line = 1 + t[..i].bytes().filter(|c| *c == b'\n').count();
    let line_start = t[..i].rfind('\n').map(|p| p + 1).unwrap_or(0);
    let col = pos - units_before(t, line_start);
    format!("{} at position {} (line {} column {})", what, pos, line, col + 1)
}

fn unexpected(t: &str, i: usize) -> String {
    let Some(tok) = t.get(i..).and_then(|r| r.chars().next()) else {
        return "Unexpected end of JSON input".into();
    };
    // V8 quotes these whole texts instead of naming the token
    if matches!(t, "NaN" | "Infinity" | "undefined" | "[object Object]") {
        return format!("\"{}\" is not valid JSON", t);
    }
    // V8's context rule: the whole text when short, else a window of 10 units either side of the token
    let units: Vec<u16> = t.encode_utf16().collect();
    let (len, pos) = (units.len(), units_before(t, i));
    let window = |a: usize, b: usize| from_utf16(&units[a..b]);
    if len < 21 {
        format!("Unexpected token '{}', \"{}\" is not valid JSON", tok, t)
    } else if pos < 10 {
        format!("Unexpected token '{}', \"{}\"... is not valid JSON", tok, window(0, pos + 10))
    } else if pos < len - 10 {
        format!("Unexpected token '{}', ...\"{}\"... is not valid JSON", tok, window(pos - 10, pos + 10))
    } else {
        format!("Unexpected token '{}', ...\"{}\" is not valid JSON", tok, window(pos - 10, len))
    }
}

impl<'a> P<'a> {
    fn ws(&mut self) {
        while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\t' | b'\n' | b'\r') {
            self.i += 1;
        }
    }
    fn value(&mut self) -> Result<Value, String> {
        self.ws();
        let Some(&c) = self.b.get(self.i) else { return Err("Unexpected end of JSON input".into()) };
        match c {
            b'{' => self.object(),
            b'[' => self.array(),
            b'"' => Ok(Value::Str(self.string()?)),
            b't' => self.word("true", Value::Bool(true)),
            b'f' => self.word("false", Value::Bool(false)),
            b'n' => self.word("null", Value::Null),
            b'-' | b'0'..=b'9' => self.number(),
            _ => Err(unexpected(self.t, self.i)),
        }
    }
    fn word(&mut self, w: &str, v: Value) -> Result<Value, String> {
        for (k, ch) in w.bytes().enumerate() {
            match self.b.get(self.i + k) {
                Some(&c) if c == ch => {}
                // a number or string where the word should go is reported as such
                Some(&c) if c.is_ascii_digit() || c == b'-' => return Err(fail_at(self.t, self.i + k, "Unexpected number in JSON")),
                Some(b'"') => return Err(fail_at(self.t, self.i + k, "Unexpected string in JSON")),
                Some(_) => return Err(unexpected(self.t, self.i + k)),
                None => return Err("Unexpected end of JSON input".into()),
            }
        }
        self.i += w.len();
        Ok(v)
    }
    fn digits(&mut self) {
        while self.b.get(self.i).is_some_and(|c| c.is_ascii_digit()) {
            self.i += 1;
        }
    }
    fn number(&mut self) -> Result<Value, String> {
        let st = self.i;
        if self.b[self.i] == b'-' {
            self.i += 1;
            if !self.b.get(self.i).is_some_and(|c| c.is_ascii_digit()) {
                return Err(fail_at(self.t, self.i, "No number after minus sign in JSON"));
            }
        }
        if self.b[self.i] == b'0' {
            self.i += 1;
            if self.b.get(self.i).is_some_and(|c| c.is_ascii_digit()) {
                return Err(fail_at(self.t, self.i, "Unexpected number in JSON"));
            }
        } else {
            self.digits();
        }
        if self.b.get(self.i) == Some(&b'.') {
            self.i += 1;
            if !self.b.get(self.i).is_some_and(|c| c.is_ascii_digit()) {
                return Err(fail_at(self.t, self.i, "Unterminated fractional number in JSON"));
            }
            self.digits();
        }
        if matches!(self.b.get(self.i), Some(b'e') | Some(b'E')) {
            self.i += 1;
            if matches!(self.b.get(self.i), Some(b'+') | Some(b'-')) {
                self.i += 1;
            }
            if !self.b.get(self.i).is_some_and(|c| c.is_ascii_digit()) {
                return Err(fail_at(self.t, self.i, "Exponent part is missing a number in JSON"));
            }
            self.digits();
        }
        Ok(Value::Num(self.t[st..self.i].parse().unwrap_or(f64::NAN)))
    }
    /// A string literal; the text is shared with the source when it has no escapes.
    fn string(&mut self) -> Result<JsStr, String> {
        self.i += 1;
        let st = self.i;
        let mut j = st;
        while j < self.b.len() && !matches!(self.b[j], b'"' | b'\\' | 0..=0x1f) {
            j += 1;
        }
        if self.b.get(j) == Some(&b'"') {
            self.i = j + 1;
            return Ok(JsStr::from(&self.t[st..j]));
        }
        let mut units: Vec<u16> = self.t[st..j].encode_utf16().collect();
        self.i = j;
        loop {
            let Some(&c) = self.b.get(self.i) else { return Err(fail_at(self.t, self.i, "Unterminated string in JSON")) };
            match c {
                b'"' => {
                    self.i += 1;
                    return Ok(JsStr::from(from_utf16(&units)));
                }
                b'\\' => {
                    let Some(&e) = self.b.get(self.i + 1) else { return Err("Unexpected end of JSON input".into()) };
                    let simple = match e {
                        b'"' => Some(0x22u16),
                        b'\\' => Some(0x5C),
                        b'/' => Some(0x2F),
                        b'b' => Some(8),
                        b'f' => Some(12),
                        b'n' => Some(10),
                        b'r' => Some(13),
                        b't' => Some(9),
                        _ => None,
                    };
                    if let Some(u) = simple {
                        units.push(u);
                        self.i += 2;
                    } else if e == b'u' {
                        // exactly four hex digits
                        // V8 reports the first of the four that is not a hex digit (or the end)
                        let hex = &self.b[(self.i + 2).min(self.b.len())..(self.i + 6).min(self.b.len())];
                        if hex.len() < 4 || !hex.iter().all(u8::is_ascii_hexdigit) {
                            let bad = hex.iter().position(|c| !c.is_ascii_hexdigit()).unwrap_or(hex.len());
                            return Err(fail_at(self.t, self.i + 2 + bad, "Bad Unicode escape in JSON"));
                        }
                        units.push(u16::from_str_radix(std::str::from_utf8(hex).unwrap_or(""), 16).unwrap_or(0));
                        self.i += 6;
                    } else {
                        return Err(fail_at(self.t, self.i + 1, "Bad escaped character in JSON"));
                    }
                }
                0..=0x1f => return Err(fail_at(self.t, self.i, "Bad control character in string literal in JSON")),
                _ => {
                    // a run of plain bytes (whole UTF-8 sequences)
                    let st = self.i;
                    let mut j = st;
                    while j < self.b.len() && !matches!(self.b[j], b'"' | b'\\' | 0..=0x1f) {
                        j += 1;
                    }
                    units.extend(self.t[st..j].encode_utf16());
                    self.i = j;
                }
            }
        }
    }
    fn enter(&mut self) -> Result<(), String> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(format!("JSON is nested more than {} levels deep", MAX_DEPTH));
        }
        Ok(())
    }
    fn array(&mut self) -> Result<Value, String> {
        self.enter()?;
        self.i += 1;
        let mut items = vec![];
        self.ws();
        if self.b.get(self.i) == Some(&b']') {
            self.i += 1;
        } else {
            loop {
                items.push(self.value()?);
                self.ws();
                match self.b.get(self.i) {
                    Some(b',') => self.i += 1,
                    Some(b']') => {
                        self.i += 1;
                        break;
                    }
                    _ => return Err(fail_at(self.t, self.i, "Expected ',' or ']' after array element in JSON")),
                }
            }
        }
        self.depth -= 1;
        Ok(Value::Arr(Rc::new(RefCell::new(items))))
    }
    fn object(&mut self) -> Result<Value, String> {
        self.enter()?;
        self.i += 1;
        let mut o = Obj::default();
        self.ws();
        if self.b.get(self.i) == Some(&b'}') {
            self.i += 1;
        } else {
            let mut first = true;
            loop {
                self.ws();
                if self.b.get(self.i) != Some(&b'"') {
                    return Err(fail_at(self.t, self.i, if first { "Expected property name or '}' in JSON" } else { "Expected double-quoted property name in JSON" }));
                }
                let k: Rc<str> = Rc::from(&*self.string()?);
                self.ws();
                if self.b.get(self.i) != Some(&b':') {
                    return Err(fail_at(self.t, self.i, "Expected ':' after property name in JSON"));
                }
                self.i += 1;
                let v = self.value()?;
                o.set(k, v);
                self.ws();
                match self.b.get(self.i) {
                    Some(b',') => self.i += 1,
                    Some(b'}') => {
                        self.i += 1;
                        break;
                    }
                    _ => return Err(fail_at(self.t, self.i, "Expected ',' or '}' after property value in JSON")),
                }
                first = false;
            }
        }
        self.depth -= 1;
        Ok(Value::Obj(Rc::new(RefCell::new(o))))
    }
}

/// JSON.parse(text): Ok(value) or the V8 message.
pub fn parse(text: &str) -> Result<Value, String> {
    let mut p = P { t: text, b: text.as_bytes(), i: 0, depth: 0 };
    let v = p.value()?;
    p.ws();
    if p.i < p.b.len() {
        return Err(fail_at(text, p.i, "Unexpected non-whitespace character after JSON"));
    }
    Ok(v)
}

/// The JSON string literal of s (quotes and escapes included), appended to out.
pub fn quote_into(out: &mut String, s: &str) {
    out.push('"');
    let plain = |c: char| c >= ' ' && c != '"' && c != '\\';
    let mut run = 0;
    for (i, c) in s.char_indices() {
        if plain(c) {
            continue;
        }
        out.push_str(&s[run..i]);
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => {
                out.push_str("\\u00");
                out.push(char::from_digit((c as u32 >> 4) & 0xf, 16).unwrap());
                out.push(char::from_digit(c as u32 & 0xf, 16).unwrap());
            }
        }
        run = i + c.len_utf8();
    }
    out.push_str(&s[run..]);
    out.push('"');
}

pub fn quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    quote_into(&mut out, s);
    out
}

/// JSON.stringify(value, undefined, indent). Ok(None) is undefined.
pub fn stringify(v: &Value, indent: &str) -> R<Option<String>> {
    let mut out = String::new();
    let mut cur = String::new();
    if !write(v, indent, &mut cur, 0, &mut out)? {
        return Ok(None);
    }
    Ok(Some(out))
}

fn is_undef(v: &Value) -> bool {
    matches!(v, Value::Undef | Value::Func(_) | Value::Native(_))
}

/// Appends the JSON text of v; false (nothing appended) when v is undefined.
fn write(v: &Value, indent: &str, cur: &mut String, depth: usize, out: &mut String) -> R<bool> {
    if depth > MAX_DEPTH {
        return Err(Box::new(Ex::Js("JSON.stringify: value is nested too deeply".into())));
    }
    match v {
        Value::Undef | Value::Func(_) | Value::Native(_) => return Ok(false),
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Num(n) => {
            if n.is_finite() {
                out.push_str(&num_to_string(*n))
            } else {
                out.push_str("null")
            }
        }
        Value::Str(s) => quote_into(out, s),
        Value::Arr(a) => {
            let items = a.borrow().clone();
            if items.is_empty() {
                out.push_str("[]");
                return Ok(true);
            }
            out.push('[');
            let outer = cur.len();
            cur.push_str(indent);
            for (n, it) in items.iter().enumerate() {
                if n > 0 {
                    out.push(',');
                }
                newline(out, indent, cur);
                if !write(it, indent, cur, depth + 1, out)? {
                    out.push_str("null");
                }
            }
            cur.truncate(outer);
            newline(out, indent, cur);
            out.push(']');
        }
        Value::Obj(o) => {
            let o = o.borrow();
            out.push('{');
            let outer = cur.len();
            cur.push_str(indent);
            let mut any = false;
            for idx in o.ordered_keys() {
                let val = &o.vals[idx];
                // the depth check comes before the undefined test, as for any value
                if depth + 1 > MAX_DEPTH {
                    return Err(Box::new(Ex::Js("JSON.stringify: value is nested too deeply".into())));
                }
                if is_undef(val) {
                    continue;
                }
                if any {
                    out.push(',');
                }
                any = true;
                newline(out, indent, cur);
                quote_into(out, &o.keys[idx]);
                out.push_str(if indent.is_empty() { ":" } else { ": " });
                write(val, indent, cur, depth + 1, out)?;
            }
            cur.truncate(outer);
            if any {
                newline(out, indent, cur);
            }
            out.push('}');
        }
    }
    Ok(true)
}

/// a line break and the current indentation (nothing when there is no indent)
fn newline(out: &mut String, indent: &str, cur: &str) {
    if !indent.is_empty() {
        out.push('\n');
        out.push_str(cur);
    }
}
