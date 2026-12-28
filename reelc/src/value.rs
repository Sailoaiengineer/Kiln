//! JS values for Reel expressions: conversions, number formatting and comparison with ECMAScript
//! semantics (number-to-string is the shortest round-trip form, as V8 prints it).
use crate::regex::is_ws;
use std::cell::{OnceCell, RefCell};
use std::collections::BTreeMap;
use std::ops::Deref;
use std::rc::Rc;

pub type ArrRef = Rc<RefCell<Vec<Value>>>;
pub type ObjRef = Rc<RefCell<Obj>>;

#[derive(Clone)]
pub enum Value {
    Undef,
    Null,
    Bool(bool),
    Num(f64),
    Str(JsStr),
    Arr(ArrRef),
    Obj(ObjRef),
    Func(Rc<crate::eval::Closure>),
    Native(crate::builtins::Native),
}

impl Value {
    /// Moves the elements of an array or object this value uniquely owns into `out`
    fn detach(&mut self, out: &mut Vec<Value>) {
        match self {
            Value::Arr(a) => {
                if let Some(c) = Rc::get_mut(a) {
                    out.append(c.get_mut());
                }
            }
            Value::Obj(o) => {
                if let Some(c) = Rc::get_mut(o) {
                    out.append(&mut c.get_mut().vals);
                }
            }
            _ => {}
        }
    }
}

/// Nested arrays and objects (a reduce that wraps its accumulator, say) are freed from a loop, not one call per level.
impl Drop for Value {
    #[inline]
    fn drop(&mut self) {
        if matches!(self, Value::Arr(_) | Value::Obj(_)) {
            free_nested(self);
        }
    }
}

#[inline(never)]
fn free_nested(v: &mut Value) {
    let mut todo = Vec::new();
    v.detach(&mut todo);
    while let Some(mut v) = todo.pop() {
        v.detach(&mut todo);
    }
}

/// An object with own properties only, in insertion order (JS ordering is applied when listing keys).
/// Small objects are searched in place; a key index is kept once there are more keys than that.
#[derive(Default)]
pub struct Obj {
    pub keys: Vec<Rc<str>>,
    pub vals: Vec<Value>,
    index: Option<BTreeMap<Rc<str>, usize>>,
}

const LINEAR_KEYS: usize = 8;

impl Obj {
    fn position(&self, k: &str) -> Option<usize> {
        match &self.index {
            Some(ix) => ix.get(k).copied(),
            None => self.keys.iter().position(|x| &**x == k),
        }
    }
    pub fn set(&mut self, k: Rc<str>, v: Value) {
        match self.position(&k) {
            Some(i) => self.vals[i] = v,
            None => {
                let n = self.keys.len();
                if self.index.is_none() && n >= LINEAR_KEYS {
                    self.index = Some(self.keys.iter().cloned().enumerate().map(|(i, k)| (k, i)).collect());
                }
                if let Some(ix) = &mut self.index {
                    ix.insert(k.clone(), n);
                }
                self.keys.push(k);
                self.vals.push(v);
            }
        }
    }
    pub fn get(&self, k: &str) -> Option<&Value> {
        self.position(k).map(|i| &self.vals[i])
    }
    /// own enumerable keys in JS order: array-index keys ascending, then the rest in insertion order
    pub fn ordered_keys(&self) -> Vec<usize> {
        let mut indexed: Vec<(u64, usize)> = vec![];
        let mut named = vec![];
        for (i, k) in self.keys.iter().enumerate() {
            match array_index(k) {
                Some(n) => indexed.push((n, i)),
                None => named.push(i),
            }
        }
        indexed.sort_by_key(|(n, _)| *n);
        indexed.into_iter().map(|(_, i)| i).chain(named).collect()
    }
}

/// The value of a canonical array-index key ("0", "17"; not "017", below 2^32 - 1)
fn array_index(k: &str) -> Option<u64> {
    let b = k.as_bytes();
    if b.is_empty() || b.len() > 10 || !b.iter().all(u8::is_ascii_digit) || (b[0] == b'0' && b.len() > 1) {
        return None;
    }
    let n: u64 = k.parse().ok()?;
    (n < 4294967295).then_some(n)
}

/// A JS string: shared, so cloning is cheap. Joining two long strings makes a rope (the two halves,
/// no copy); the text is built once, when something first reads it, so a string grown by repeated
/// `+` costs time linear in its length, as in JS engines.
#[derive(Clone)]
pub struct JsStr(Rc<StrNode>);

pub struct StrNode {
    /// the text, once built (a flat string has it from the start)
    flat: OnceCell<Box<str>>,
    /// the UTF-16 code units, once asked for
    wide: OnceCell<Box<[u16]>>,
    /// the halves of a rope that is not built yet
    parts: RefCell<Option<(JsStr, JsStr)>>,
    bytes: usize,
    /// length in UTF-16 units (what JS calls length)
    units: usize,
    ascii: bool,
}

/// joins shorter than this are copied at once
const ROPE_MIN: usize = 256;

impl JsStr {
    fn flat(text: Box<str>, units: usize, ascii: bool) -> JsStr {
        let bytes = text.len();
        JsStr(Rc::new(StrNode { flat: OnceCell::from(text), wide: OnceCell::new(), parts: RefCell::new(None), bytes, units, ascii }))
    }
    /// true when every char is ASCII (then a code unit is a byte); known without a scan
    pub fn is_ascii(&self) -> bool {
        self.0.ascii
    }
    /// the UTF-16 code units (built once per string)
    pub fn units(&self) -> &[u16] {
        self.0.wide.get_or_init(|| self.encode_utf16().collect())
    }
    /// UTF-16 length, without building the text
    pub fn len16(&self) -> usize {
        self.0.units
    }
    /// a + b (ropes for long joins)
    pub fn concat(a: &JsStr, b: &JsStr) -> JsStr {
        let (bytes, units, ascii) = (a.0.bytes + b.0.bytes, a.0.units + b.0.units, a.0.ascii && b.0.ascii);
        if bytes < ROPE_MIN {
            let mut s = String::with_capacity(bytes);
            s.push_str(a);
            s.push_str(b);
            return JsStr::flat(s.into_boxed_str(), units, ascii);
        }
        JsStr(Rc::new(StrNode { flat: OnceCell::new(), wide: OnceCell::new(), parts: RefCell::new(Some((a.clone(), b.clone()))), bytes, units, ascii }))
    }
}

impl Deref for JsStr {
    type Target = str;
    fn deref(&self) -> &str {
        self.0.text()
    }
}

impl From<&str> for JsStr {
    fn from(s: &str) -> JsStr {
        let ascii = s.is_ascii();
        let units = if ascii { s.len() } else { s.encode_utf16().count() };
        JsStr::flat(Box::from(s), units, ascii)
    }
}

impl From<String> for JsStr {
    fn from(s: String) -> JsStr {
        JsStr::from(s.as_str())
    }
}

impl PartialEq for JsStr {
    fn eq(&self, other: &JsStr) -> bool {
        self.0.text() == other.0.text()
    }
}

impl std::fmt::Debug for JsStr {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "{:?}", self.0.text())
    }
}

impl StrNode {
    fn text(&self) -> &str {
        if let Some(t) = self.flat.get() {
            return t;
        }
        // the leaves in order, found without recursion (a left-deep rope can be very deep)
        let mut out = String::with_capacity(self.bytes);
        let mut pending: Vec<JsStr> = vec![];
        if let Some((l, r)) = &*self.parts.borrow() {
            pending.push(r.clone());
            pending.push(l.clone());
        }
        while let Some(p) = pending.pop() {
            if let Some(t) = p.0.flat.get() {
                out.push_str(t);
            } else if let Some((l, r)) = &*p.0.parts.borrow() {
                pending.push(r.clone());
                pending.push(l.clone());
            }
        }
        let _ = self.flat.set(out.into_boxed_str());
        // the halves are no longer needed
        *self.parts.borrow_mut() = None;
        self.flat.get().map(|t| &**t).unwrap_or("")
    }
}

impl Drop for StrNode {
    /// Frees a rope iteratively: a deep chain of halves would otherwise recurse once per level.
    fn drop(&mut self) {
        let mut pending: Vec<JsStr> = vec![];
        if let Some((l, r)) = self.parts.get_mut().take() {
            pending.push(l);
            pending.push(r);
        }
        while let Some(s) = pending.pop() {
            if let Ok(mut node) = Rc::try_unwrap(s.0) {
                if let Some((l, r)) = node.parts.get_mut().take() {
                    pending.push(l);
                    pending.push(r);
                }
            }
        }
    }
}

impl Value {
    pub fn str(s: &str) -> Value {
        Value::Str(JsStr::from(s))
    }
    pub fn is_nullish(&self) -> bool {
        matches!(self, Value::Undef | Value::Null)
    }
    pub fn truthy(&self) -> bool {
        match self {
            Value::Undef | Value::Null => false,
            Value::Bool(b) => *b,
            Value::Num(n) => !(*n == 0.0 || n.is_nan()),
            Value::Str(s) => !s.is_empty(),
            _ => true,
        }
    }
    pub fn type_of(&self) -> &'static str {
        match self {
            Value::Undef => "undefined",
            Value::Null => "object",
            Value::Bool(_) => "boolean",
            Value::Num(_) => "number",
            Value::Str(_) => "string",
            Value::Arr(_) | Value::Obj(_) => "object",
            Value::Native(n) if n.is_namespace() => "object",
            Value::Func(_) | Value::Native(_) => "function",
        }
    }
}

/// decimal digits of an integer (no formatting machinery)
fn int_to_string(n: i64) -> String {
    let mut buf = [0u8; 20];
    let mut i = buf.len();
    let mut m = n.unsigned_abs();
    loop {
        i -= 1;
        buf[i] = b'0' + (m % 10) as u8;
        m /= 10;
        if m == 0 {
            break;
        }
    }
    if n < 0 {
        i -= 1;
        buf[i] = b'-';
    }
    std::str::from_utf8(&buf[i..]).unwrap_or("").to_string()
}

/// Number::toString(10)
pub fn num_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x == 0.0 {
        return "0".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if x.trunc() == x && x.abs() < 1e15 {
        return int_to_string(x as i64);
    }
    let neg = x < 0.0;
    let s = format!("{:e}", x.abs());
    let (mant, exp) = s.split_once('e').unwrap();
    let e: i64 = exp.parse().unwrap();
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i64;
    let n = e + 1;
    let body = if k <= n && n <= 21 {
        format!("{}{}", digits, "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{}", "0".repeat((-n) as usize), digits)
    } else {
        let ee = n - 1;
        let sign = if ee < 0 { "-" } else { "+" };
        if k == 1 {
            format!("{}e{}{}", digits, sign, ee.abs())
        } else {
            format!("{}.{}e{}{}", &digits[..1], &digits[1..], sign, ee.abs())
        }
    };
    if neg { format!("-{}", body) } else { body }
}

/// Number.prototype.toFixed(f): the exact binary value rounded half up to f decimals (the spec's "larger n").
pub fn to_fixed(x: f64, f: usize) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.abs() >= 1e21 || x.is_infinite() {
        return num_to_string(x);
    }
    let mut digits = round_scaled(x.abs(), f);
    if digits.len() <= f {
        digits.insert_str(0, &"0".repeat(f + 1 - digits.len()));
    }
    let int_len = digits.len() - f;
    let mut out = String::with_capacity(digits.len() + 2);
    if x < 0.0 {
        out.push('-');
    }
    out.push_str(&digits[..int_len]);
    if f > 0 {
        out.push('.');
        out.push_str(&digits[int_len..]);
    }
    out
}

/// The decimal digits of floor(x * 10^f + 1/2) for a finite x >= 0, computed exactly. With x = m * 2^e (m the 53-bit
/// mantissa) this is integer arithmetic: A = m * 10^f, then A << e, or (A + 2^(k-1)) >> k for e = -k.
fn round_scaled(x: f64, f: usize) -> String {
    let bits = x.to_bits();
    let biased = ((bits >> 52) & 0x7ff) as i32;
    let frac = bits & ((1 << 52) - 1);
    let (m, e) = if biased == 0 { (frac, -1074) } else { (frac | (1 << 52), biased - 1075) };
    let mut a = Big::from_u64(m);
    let mut left = f;
    while left >= 9 {
        a.mul_small(1_000_000_000);
        left -= 9;
    }
    a.mul_small(10u32.pow(left as u32));
    if e >= 0 {
        a.shl(e as usize).to_decimal()
    } else {
        let k = (-e) as usize;
        a.add_bit(k - 1);
        a.shr(k).to_decimal()
    }
}

/// A non-negative integer as little-endian 32-bit limbs, with the operations toFixed needs.
struct Big(Vec<u32>);

impl Big {
    fn from_u64(v: u64) -> Big {
        let mut b = Big(vec![v as u32, (v >> 32) as u32]);
        b.trim();
        b
    }
    fn trim(&mut self) {
        while self.0.len() > 1 && self.0[self.0.len() - 1] == 0 {
            self.0.pop();
        }
    }
    fn mul_small(&mut self, m: u32) {
        let mut carry = 0u64;
        for limb in self.0.iter_mut() {
            let t = *limb as u64 * m as u64 + carry;
            *limb = t as u32;
            carry = t >> 32;
        }
        if carry > 0 {
            self.0.push(carry as u32);
        }
    }
    fn add_bit(&mut self, bit: usize) {
        let mut j = bit / 32;
        if j >= self.0.len() {
            self.0.resize(j + 1, 0);
        }
        let mut carry = 1u64 << (bit % 32);
        while carry > 0 {
            if j == self.0.len() {
                self.0.push(0);
            }
            let t = self.0[j] as u64 + carry;
            self.0[j] = t as u32;
            carry = t >> 32;
            j += 1;
        }
    }
    fn shl(&self, bits: usize) -> Big {
        let (words, b) = (bits / 32, bits % 32);
        let mut out = vec![0u32; self.0.len() + words + 1];
        for (i, &limb) in self.0.iter().enumerate() {
            let v = (limb as u64) << b;
            out[i + words] |= v as u32;
            out[i + words + 1] |= (v >> 32) as u32;
        }
        let mut r = Big(out);
        r.trim();
        r
    }
    fn shr(&self, bits: usize) -> Big {
        let (words, b) = (bits / 32, bits % 32);
        let limb = |i: usize| self.0.get(i).copied().unwrap_or(0) as u64;
        let mut out: Vec<u32> = (0..self.0.len().saturating_sub(words)).map(|i| ((limb(i + words + 1) << 32 | limb(i + words)) >> b) as u32).collect();
        if out.is_empty() {
            out.push(0);
        }
        let mut r = Big(out);
        r.trim();
        r
    }
    fn to_decimal(&self) -> String {
        let mut limbs = self.0.clone();
        let mut chunks: Vec<u32> = vec![];
        while limbs.iter().any(|&l| l != 0) {
            let mut rem = 0u64;
            for limb in limbs.iter_mut().rev() {
                let cur = rem << 32 | *limb as u64;
                *limb = (cur / 1_000_000_000) as u32;
                rem = cur % 1_000_000_000;
            }
            chunks.push(rem as u32);
        }
        let Some(top) = chunks.pop() else { return "0".into() };
        let mut s = top.to_string();
        for c in chunks.iter().rev() {
            s.push_str(&format!("{:09}", c));
        }
        s
    }
}

/// StringToNumber (ToNumber of a string).
pub fn str_to_num(s: &str) -> f64 {
    let t = trim(s);
    if t.is_empty() {
        return 0.0;
    }
    let radix = match t.get(..2) {
        Some("0x") | Some("0X") => 16,
        Some("0o") | Some("0O") => 8,
        Some("0b") | Some("0B") => 2,
        _ => 0,
    };
    if radix != 0 {
        let mut v = 0f64;
        for c in t[2..].chars() {
            match c.to_digit(radix) {
                Some(d) => v = v * radix as f64 + d as f64,
                None => return f64::NAN,
            }
        }
        return if t.len() > 2 { v } else { f64::NAN };
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    if is_decimal_literal(t) { t.parse::<f64>().unwrap_or(f64::NAN) } else { f64::NAN }
}

/// [+-]? (digits [. digits?] | . digits) ([eE] [+-]? digits)?
fn is_decimal_literal(t: &str) -> bool {
    let b = t.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let d0 = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let int_digits = i - d0;
    let mut frac_digits = 0;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let f0 = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        frac_digits = i - f0;
    }
    if int_digits + frac_digits == 0 {
        return false;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let e0 = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == e0 {
            return false;
        }
    }
    i == b.len()
}

/// JS String.prototype.trim (WhiteSpace and LineTerminator).
pub fn trim(s: &str) -> &str {
    s.trim_matches(is_ws)
}
pub fn trim_start(s: &str) -> &str {
    s.trim_start_matches(is_ws)
}
pub fn trim_end(s: &str) -> &str {
    s.trim_end_matches(is_ws)
}

pub fn utf16_len(s: &str) -> usize {
    if s.is_ascii() { s.len() } else { s.encode_utf16().count() }
}

/// Converts a code-unit sequence back to text; lone surrogates become U+FFFD (a documented limit).
pub fn from_utf16(units: &[u16]) -> String {
    char::decode_utf16(units.iter().copied()).map(|r| r.unwrap_or('\u{FFFD}')).collect()
}

pub fn to_int32(n: f64) -> i32 {
    if !n.is_finite() {
        return 0;
    }
    let m = n.trunc() % 4294967296.0;
    let m = if m < 0.0 { m + 4294967296.0 } else { m };
    (m as u64 as u32) as i32
}

/// Strict equality (===).
pub fn strict_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Undef, Value::Undef) | (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::Num(x), Value::Num(y)) => x == y,
        (Value::Str(x), Value::Str(y)) => x == y,
        (Value::Arr(x), Value::Arr(y)) => Rc::ptr_eq(x, y),
        (Value::Obj(x), Value::Obj(y)) => Rc::ptr_eq(x, y),
        (Value::Func(x), Value::Func(y)) => Rc::ptr_eq(x, y),
        (Value::Native(x), Value::Native(y)) => x.same(y),
        _ => false,
    }
}

/// UTF-16 code unit order, as JS compares strings.
pub fn str_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    if a.is_ascii() && b.is_ascii() {
        a.cmp(b)
    } else {
        a.encode_utf16().cmp(b.encode_utf16())
    }
}

#[cfg(test)]
mod tests {
    use super::to_fixed;

    /// The former implementation: the exact decimal expansion (1100 digits), then round half up. Slow, but exact.
    fn to_fixed_by_expansion(x: f64, f: usize) -> String {
        if x.is_nan() {
            return "NaN".into();
        }
        if x.abs() >= 1e21 || x.is_infinite() {
            return super::num_to_string(x);
        }
        let neg = x < 0.0;
        let exact = format!("{:.1100}", x.abs());
        let (int, frac) = exact.split_once('.').unwrap();
        let mut digits: Vec<u8> = int.bytes().chain(frac.bytes().take(f)).map(|b| b - b'0').collect();
        if frac.as_bytes().get(f).map(|b| *b >= b'5').unwrap_or(false) {
            let mut i = digits.len();
            loop {
                if i == 0 {
                    digits.insert(0, 1);
                    break;
                }
                i -= 1;
                if digits[i] == 9 {
                    digits[i] = 0;
                } else {
                    digits[i] += 1;
                    break;
                }
            }
        }
        let int_len = digits.len() - f;
        let mut out = String::new();
        if neg {
            out.push('-');
        }
        out.extend(digits[..int_len].iter().map(|d| (d + b'0') as char));
        if f > 0 {
            out.push('.');
            out.extend(digits[int_len..].iter().map(|d| (d + b'0') as char));
        }
        out
    }

    #[test]
    fn to_fixed_matches_the_exact_expansion() {
        let mut vals = vec![0.0, -0.0, 0.5, 1.5, 2.5, -2.5, 1.005, 0.125, 8.345, 1e-7, -1e-7, 1e-300, 5e-324, 123456.789, 1e20, 999.9999, 0.1 + 0.2, 1.0 / 3.0, 9007199254740993.0];
        let mut s: u64 = 0x9E37_79B9_7F4A_7C15;
        for _ in 0..300 {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            let x = f64::from_bits(s);
            if x.is_finite() && x.abs() < 1e22 {
                vals.push(x);
            }
            vals.push((s % 100_000) as f64 / 1000.0);
        }
        for x in vals {
            for f in [0usize, 1, 2, 3, 7, 20, 100] {
                assert_eq!(to_fixed(x, f), to_fixed_by_expansion(x, f), "x={:e} f={}", x, f);
            }
        }
    }
}
