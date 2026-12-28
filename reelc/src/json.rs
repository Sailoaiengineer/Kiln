//! JSON.parse (V8 wording for its errors) and JSON.stringify for Reel data and expressions.
use crate::eval::{Ex, R};
use crate::value::*;
use std::cell::RefCell;
use std::rc::Rc;

const MAX_DEPTH: usize = 200;

struct P<'a> {
    s: &'a [char],
    i: usize,
    depth: usize,
}

/// position in UTF-16 units, as V8 reports it
fn units_before(s: &[char], i: usize) -> usize {
    s[..i].iter().map(|c| c.len_utf16()).sum()
}

fn fail_at(s: &[char], i: usize, what: &str) -> String {
    let pos = units_before(s, i);
    let line = 1 + s[..i].iter().filter(|c| **c == '\n').count();
    let col = pos - units_before(s, s[..i].iter().rposition(|c| *c == '\n').map(|p| p + 1).unwrap_or(0));
    format!("{} in JSON at position {} (line {} column {})", what, pos, line, col + 1)
}

fn unexpected(s: &[char], i: usize) -> String {
    if i >= s.len() {
        return "Unexpected end of JSON input".into();
    }
    let src: String = s.iter().collect();
    let tok = s[i];
    let shown = if s.len() <= 40 {
        format!("\"{}\"", src)
    } else {
        let a = i.saturating_sub(10);
        let b = (i + 10).min(s.len());
        format!("{}\"{}\"{}", if a > 0 { "..." } else { "" }, s[a..b].iter().collect::<String>(), if b < s.len() { "..." } else { "" })
    };
    format!("Unexpected token '{}', {} is not valid JSON", tok, shown)
}

impl<'a> P<'a> {
    fn ws(&mut self) {
        while self.i < self.s.len() && matches!(self.s[self.i], ' ' | '\t' | '\n' | '\r') {
            self.i += 1;
        }
    }
    fn value(&mut self) -> Result<Value, String> {
        self.ws();
        let Some(&c) = self.s.get(self.i) else { return Err("Unexpected end of JSON input".into()) };
        match c {
            '{' => self.object(),
            '[' => self.array(),
            '"' => Ok(Value::Str(Rc::from(self.string()?.as_str()))),
            't' => self.word("true", Value::Bool(true)),
            'f' => self.word("false", Value::Bool(false)),
            'n' => self.word("null", Value::Null),
            '-' | '0'..='9' => self.number(),
            _ => Err(unexpected(self.s, self.i)),
        }
    }
    fn word(&mut self, w: &str, v: Value) -> Result<Value, String> {
        for (k, ch) in w.chars().enumerate() {
            match self.s.get(self.i + k) {
                Some(&c) if c == ch => {}
                Some(_) => return Err(unexpected(self.s, self.i + k)),
                None => return Err("Unexpected end of JSON input".into()),
            }
        }
        self.i += w.len();
        Ok(v)
    }
    fn number(&mut self) -> Result<Value, String> {
        let st = self.i;
        if self.s[self.i] == '-' {
            self.i += 1;
            if !self.s.get(self.i).map(|c| c.is_ascii_digit()).unwrap_or(false) {
                return Err(fail_at(self.s, self.i, "No number after minus sign"));
            }
        }
        if self.s[self.i] == '0' {
            self.i += 1;
        } else {
            while self.s.get(self.i).map(|c| c.is_ascii_digit()).unwrap_or(false) {
                self.i += 1;
            }
        }
        if self.s.get(self.i) == Some(&'.') {
            self.i += 1;
            if !self.s.get(self.i).map(|c| c.is_ascii_digit()).unwrap_or(false) {
                return Err(fail_at(self.s, self.i, "Unterminated fractional number"));
            }
            while self.s.get(self.i).map(|c| c.is_ascii_digit()).unwrap_or(false) {
                self.i += 1;
            }
        }
        if matches!(self.s.get(self.i), Some('e') | Some('E')) {
            self.i += 1;
            if matches!(self.s.get(self.i), Some('+') | Some('-')) {
                self.i += 1;
            }
            if !self.s.get(self.i).map(|c| c.is_ascii_digit()).unwrap_or(false) {
                return Err(fail_at(self.s, self.i, "Exponent part is missing a number"));
            }
            while self.s.get(self.i).map(|c| c.is_ascii_digit()).unwrap_or(false) {
                self.i += 1;
            }
        }
        let text: String = self.s[st..self.i].iter().collect();
        Ok(Value::Num(text.parse().unwrap_or(f64::NAN)))
    }
    fn string(&mut self) -> Result<String, String> {
        self.i += 1;
        let mut units: Vec<u16> = vec![];
        loop {
            let Some(&c) = self.s.get(self.i) else { return Err(fail_at(self.s, self.i, "Unterminated string")) };
            match c {
                '"' => {
                    self.i += 1;
                    return Ok(from_utf16(&units));
                }
                '\\' => {
                    let Some(&e) = self.s.get(self.i + 1) else { return Err(fail_at(self.s, self.i + 1, "Unterminated string")) };
                    let simple = match e {
                        '"' => Some(0x22u16),
                        '\\' => Some(0x5C),
                        '/' => Some(0x2F),
                        'b' => Some(8),
                        'f' => Some(12),
                        'n' => Some(10),
                        'r' => Some(13),
                        't' => Some(9),
                        _ => None,
                    };
                    if let Some(u) = simple {
                        units.push(u);
                        self.i += 2;
                    } else if e == 'u' {
                        let hex: String = self.s.get(self.i + 2..self.i + 6).map(|h| h.iter().collect()).unwrap_or_default();
                        match u16::from_str_radix(&hex, 16) {
                            Ok(v) if hex.len() == 4 => units.push(v),
                            _ => return Err(fail_at(self.s, self.i + 2, "Bad Unicode escape")),
                        }
                        self.i += 6;
                    } else {
                        return Err(fail_at(self.s, self.i + 1, "Bad escaped character"));
                    }
                }
                c if (c as u32) < 0x20 => return Err(fail_at(self.s, self.i, "Bad control character in string literal")),
                c => {
                    let mut buf = [0u16; 2];
                    units.extend_from_slice(c.encode_utf16(&mut buf));
                    self.i += 1;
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
        if self.s.get(self.i) == Some(&']') {
            self.i += 1;
        } else {
            loop {
                items.push(self.value()?);
                self.ws();
                match self.s.get(self.i) {
                    Some(',') => self.i += 1,
                    Some(']') => {
                        self.i += 1;
                        break;
                    }
                    Some(_) => return Err(fail_at(self.s, self.i, "Expected ',' or ']' after array element")),
                    None => return Err("Unexpected end of JSON input".into()),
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
        if self.s.get(self.i) == Some(&'}') {
            self.i += 1;
        } else {
            let mut first = true;
            loop {
                self.ws();
                if self.s.get(self.i) != Some(&'"') {
                    return Err(match self.s.get(self.i) {
                        None => "Unexpected end of JSON input".into(),
                        Some(_) if first => fail_at(self.s, self.i, "Expected property name or '}'"),
                        Some(_) => fail_at(self.s, self.i, "Expected double-quoted property name"),
                    });
                }
                let k = self.string()?;
                self.ws();
                if self.s.get(self.i) != Some(&':') {
                    return Err(match self.s.get(self.i) {
                        None => "Unexpected end of JSON input".into(),
                        Some(_) => fail_at(self.s, self.i, "Expected ':' after property name"),
                    });
                }
                self.i += 1;
                let v = self.value()?;
                o.set(Rc::from(k.as_str()), v);
                self.ws();
                match self.s.get(self.i) {
                    Some(',') => self.i += 1,
                    Some('}') => {
                        self.i += 1;
                        break;
                    }
                    Some(_) => return Err(fail_at(self.s, self.i, "Expected ',' or '}' after property value")),
                    None => return Err("Unexpected end of JSON input".into()),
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
    let s: Vec<char> = text.chars().collect();
    let mut p = P { s: &s, i: 0, depth: 0 };
    let v = p.value()?;
    p.ws();
    if p.i < s.len() {
        return Err(fail_at(&s, p.i, "Unexpected non-whitespace character after JSON"));
    }
    Ok(v)
}

pub fn quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// JSON.stringify(value, undefined, indent). Ok(None) is undefined.
pub fn stringify(v: &Value, indent: &str) -> R<Option<String>> {
    fn go(v: &Value, indent: &str, cur: &str, depth: usize) -> R<Option<String>> {
        if depth > MAX_DEPTH {
            return Err(Ex::Js("JSON.stringify: value is nested too deeply".into()));
        }
        Ok(Some(match v {
            Value::Undef | Value::Func(_) | Value::Native(_) => return Ok(None),
            Value::Null => "null".into(),
            Value::Bool(b) => b.to_string(),
            Value::Num(n) => if n.is_finite() { num_to_string(*n) } else { "null".into() },
            Value::Str(s) => quote(s),
            Value::Arr(a) => {
                let items = a.borrow().clone();
                if items.is_empty() {
                    return Ok(Some("[]".into()));
                }
                let inner = format!("{}{}", cur, indent);
                let mut parts = vec![];
                for it in &items {
                    parts.push(go(it, indent, &inner, depth + 1)?.unwrap_or_else(|| "null".into()));
                }
                wrap('[', ']', &parts, indent, cur, &inner)
            }
            Value::Obj(o) => {
                let o = o.borrow();
                let mut parts = vec![];
                for idx in o.ordered_keys() {
                    let inner = format!("{}{}", cur, indent);
                    if let Some(s) = go(&o.vals[idx], indent, &inner, depth + 1)? {
                        let sep = if indent.is_empty() { ":" } else { ": " };
                        parts.push(format!("{}{}{}", quote(&o.keys[idx]), sep, s));
                    }
                }
                if parts.is_empty() {
                    return Ok(Some("{}".into()));
                }
                let inner = format!("{}{}", cur, indent);
                wrap('{', '}', &parts, indent, cur, &inner)
            }
        }))
    }
    fn wrap(open: char, close: char, parts: &[String], indent: &str, cur: &str, inner: &str) -> String {
        if indent.is_empty() {
            return format!("{}{}{}", open, parts.join(","), close);
        }
        format!("{}\n{}{}\n{}{}", open, inner, parts.join(&format!(",\n{}", inner)), cur, close)
    }
    go(v, indent, "", 0)
}
