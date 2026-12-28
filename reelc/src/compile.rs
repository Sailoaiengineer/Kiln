//! The compile walk: a port of compile.js (kids, node, element, components, page assembly).
//! Tag functions live in tags.rs. Every node appends its HTML to one output buffer passed down the walk.
//! Evaluation order and warning order follow compile.js.
use crate::eval::{self, Ctx, Ex, Scope};
use crate::expr::{self, Expr};
use crate::html::{self, Doc, ROOT};
use crate::json;
use crate::tags;
use crate::value::*;
use crate::{Diag, Env, Output, MAX_DEPTH, MAX_OUTPUT, MAX_STEPS};
use std::collections::BTreeMap;
use std::rc::Rc;

pub type CR<T> = Result<T, Diag>;

pub const LOOKS: &[&str] = &["house"];
pub const RAW: &[&str] = &["script", "style", "pre", "textarea"];
pub const VOID: &[&str] = &["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"];
pub const MOTION: &[&str] = &["from", "to", "at", "ease", "stagger", "dur", "parallax", "start", "end"];
pub const HTML_TAGS: &[&str] = &[
    "a", "abbr", "address", "article", "aside", "audio", "b", "blockquote", "body", "br", "button", "canvas", "caption", "cite", "code", "col", "colgroup", "dd", "del", "details", "div", "dl", "dt", "em", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "head", "header", "hr", "html", "i", "iframe", "img", "input", "label", "legend", "li", "link", "main", "mark", "meta", "nav", "noscript", "ol", "option", "p", "picture", "pre", "q", "s", "section", "select", "small", "source", "span", "strong", "style", "sub", "summary", "sup", "svg", "table", "tbody", "td", "template", "textarea", "tfoot", "th", "thead", "time", "title", "tr", "u", "ul", "video",
];

/// A hasher for the fixed name tables (tag names): multiplicative, no randomness. Not for attacker-chosen keys.
#[derive(Default)]
pub struct NameHasher(u64);

impl std::hash::Hasher for NameHasher {
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0.rotate_left(5) ^ b as u64).wrapping_mul(0x51_7c_c1_b7_27_22_0a_95);
        }
    }
    fn finish(&self) -> u64 {
        self.0
    }
}

/// A hasher for addresses (the expression cache keys): a multiplicative mix, not for text
#[derive(Default)]
pub struct AddrHasher(u64);

impl std::hash::Hasher for AddrHasher {
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0.rotate_left(8) ^ b as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        }
    }
    fn write_usize(&mut self, n: usize) {
        self.0 = (self.0 ^ n as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15).rotate_left(32);
    }
    fn finish(&self) -> u64 {
        let h = self.0;
        (h ^ (h >> 29)).wrapping_mul(0xBF58_476D_1CE4_E5B9) ^ (h >> 32)
    }
}

/// A map keyed by fixed names (tag names), with the NameHasher
pub type NameMap<K, V> = std::collections::HashMap<K, V, std::hash::BuildHasherDefault<NameHasher>>;

/// t.toLowerCase() is in `list` (ASCII names: no allocation for ASCII tag names)
pub fn lower_in(t: &str, list: &[&str]) -> bool {
    if t.is_ascii() {
        list.iter().any(|x| x.eq_ignore_ascii_case(t))
    } else {
        let l = t.to_lowercase();
        list.contains(&l.as_str())
    }
}

/// Object.prototype names: JS would find these through the prototype of the tag/component tables.
pub const PROTO_NAMES: &[&str] = &["constructor", "__proto__", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toString", "valueOf", "toLocaleString"];

pub struct Comp {
    pub doc: usize,
    pub node: usize,
    pub props: Vec<String>,
}

pub struct Clip {
    pub id: Value,
    pub seq: Value,
    pub frames: Value,
    pub alt: Value,
    pub src: Value,
}

pub struct Font {
    pub src: Value,
    pub weight: Value,
    pub family: Value,
    pub style: Value,
}

#[derive(Default)]
pub struct Seo {
    pub description: Option<Value>,
    pub image: Option<Value>,
    pub canonical: Option<Value>,
    pub title: Option<Value>,
    pub jsonld: Option<String>,
}

/// The raw attributes of an element: (name, source value) in JS object order.
pub type Raw = Rc<Vec<(String, String)>>;

/// Attributes after evaluation: names borrowed from the raw attributes, values in JS order.
pub type Attrs<'r> = Vec<(&'r str, Value)>;

pub fn attr_get(a: &[(&str, Value)], k: &str) -> Value {
    a.iter().find(|(n, _)| *n == k).map(|(_, v)| v.clone()).unwrap_or(Value::Undef)
}

/// The source value of the first raw attribute named k
pub fn raw_get<'a>(raw: &'a [(String, String)], k: &str) -> Option<&'a str> {
    raw.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str())
}

pub struct Compiler<'e> {
    pub env: &'e dyn Env,
    pub root: String,
    /// UTF-16 indexes of the newlines of the main source (for error lines)
    pub nl: Vec<usize>,
    pub docs: Vec<Rc<Doc>>,
    pub components: BTreeMap<String, Rc<Comp>>,
    pub clips: Vec<Clip>,
    pub dust: String,
    pub nav: String,
    pub theme: Vec<(String, Value)>,
    pub fonts: Vec<Font>,
    pub seo: Seo,
    pub warnings: Vec<Diag>,
    pub rx_budget: u64,
    pub cx: Ctx,
    pub depth: usize,
    /// parsed expressions by their text (each distinct text is parsed once)
    pub expr_cache: std::collections::HashMap<Rc<str>, Rc<Result<Expr, String>>>,
    /// the same expressions by the address of their text (the text is compared on a hit)
    pub expr_by_addr: std::collections::HashMap<(usize, usize), (Rc<str>, Rc<Result<Expr, String>>), std::hash::BuildHasherDefault<AddrHasher>>,
    /// how many scope names so far were not valid parameter names (0: ev need not check the scope)
    pub bad_names: usize,
}

/// Path normalisation like path.join: joins, resolves "." and "..". None when it escapes the root.
pub fn normalize(path: &str) -> Option<String> {
    let mut parts: Vec<&str> = vec![];
    for p in path.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    Some(parts.join("/"))
}

pub fn fail_diag(tag: &str, msg: &str, line: Option<usize>, fix: Option<&str>) -> Diag {
    let hint = fix.map(|f| format!(" — fix: {}", f)).unwrap_or_default();
    Diag { message: format!("<{}>: {}{}", tag, msg, hint), line, tag: Some(tag.to_string()), fix: fix.map(|s| s.to_string()) }
}

/// Appends v with & " < > escaped (esc() of compile.js)
pub fn esc_into(out: &mut String, s: &str) {
    let b = s.as_bytes();
    let mut last = 0;
    for (i, &c) in b.iter().enumerate() {
        let rep = match c {
            b'&' => "&amp;",
            b'"' => "&quot;",
            b'<' => "&lt;",
            b'>' => "&gt;",
            _ => continue,
        };
        out.push_str(&s[last..i]);
        out.push_str(rep);
        last = i + 1;
    }
    out.push_str(&s[last..]);
}

/// esc(): String(v ?? '') with & " < > escaped
pub fn esc_s(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    esc_into(&mut o, s);
    o
}

/// The JS-visible text of a value, as String(v) would give it (undefined and null are '').
pub fn vstr(v: &Value) -> CR<String> {
    match v {
        Value::Undef | Value::Null => Ok(String::new()),
        other => to_str(other),
    }
}

pub fn to_str(v: &Value) -> CR<String> {
    eval::to_string(v).map_err(|e| ex_diag(e, None))
}

pub fn ex_diag(e: Ex, expr: Option<&str>) -> Diag {
    match e {
        Ex::Js(m) => Diag { message: match expr { Some(x) => format!("{{{}}}: {}", x, m), None => m }, line: None, tag: None, fix: None },
        Ex::Limit(m) => Diag { message: m, line: None, tag: None, fix: None },
    }
}

/// Appends ` prefix+name="v"` for a value as attr() builds it: nothing for undefined, null and false,
/// a bare attribute for true, the escaped text otherwise.
pub fn attr_write(out: &mut String, pfx: &str, name: &str, v: &Value) -> CR<()> {
    match v {
        Value::Undef | Value::Null | Value::Bool(false) => {}
        Value::Bool(true) => {
            out.push(' ');
            out.push_str(pfx);
            out.push_str(name);
        }
        Value::Str(s) => attr_str_write(out, pfx, name, s),
        other => attr_str_write(out, pfx, name, &to_str(other)?),
    }
    Ok(())
}

/// attr_write, except that an empty string is a bare attribute (bare_empty)
pub fn attr_write_bare(out: &mut String, pfx: &str, name: &str, v: &Value) -> CR<()> {
    match v {
        Value::Str(s) if s.is_empty() => {
            out.push(' ');
            out.push_str(pfx);
            out.push_str(name);
            Ok(())
        }
        _ => attr_write(out, pfx, name, v),
    }
}

pub fn attr_str_write(out: &mut String, pfx: &str, name: &str, v: &str) {
    out.push(' ');
    out.push_str(pfx);
    out.push_str(name);
    out.push_str("=\"");
    esc_into(out, v);
    out.push('"');
}

/// The lone-expression form `{expr}` (whole string), or None.
pub fn lone_expr(s: &str) -> Option<&str> {
    let inner = s.strip_prefix('{')?.strip_suffix('}')?;
    let mut cs = inner.chars();
    let first = cs.next()?;
    if crate::regex::is_ws(first) || first == '{' || first == '}' {
        return None;
    }
    if inner[first.len_utf8()..].contains(['{', '}']) {
        return None;
    }
    Some(inner)
}

/// The next {expr} at or after `from`: (start, end, expr) with byte offsets, as /\{([^\s{}][^{}]*)\}/g.
pub fn find_expr(s: &str, from: usize) -> Option<(usize, usize, &str)> {
    let b = s.as_bytes();
    let mut i = from;
    while let Some(off) = b[i..].iter().position(|&c| c == b'{') {
        let open = i + off;
        if let Some(c) = s[open + 1..].chars().next() {
            if !crate::regex::is_ws(c) && c != '{' && c != '}' {
                let body_start = open + 1;
                let mut j = body_start + c.len_utf8();
                while j < b.len() && b[j] != b'{' && b[j] != b'}' {
                    j += 1;
                }
                if j < b.len() && b[j] == b'}' {
                    return Some((open, j + 1, &s[body_start..j]));
                }
            }
        }
        i = open + 1;
    }
    None
}

/// JS whitespace split: /\s+/ with JS semantics (a leading or trailing empty piece is kept; "" gives [""]).
pub fn split_ws(s: &str) -> Vec<&str> {
    let parts: Vec<&str> = s.split(crate::regex::is_ws).collect();
    let n = parts.len();
    parts.into_iter().enumerate().filter(|(i, p)| !p.is_empty() || *i == 0 || *i + 1 == n).map(|(_, p)| p).collect()
}

/// The JS whitespace character at byte `i` of s: its byte length, or 0 (also at the end)
fn ws_len_at(s: &str, i: usize) -> usize {
    match s.as_bytes().get(i) {
        None => 0,
        Some(&b) if b < 0x80 => crate::regex::is_ws(b as char) as usize,
        Some(_) => match s[i..].chars().next() {
            Some(c) if crate::regex::is_ws(c) => c.len_utf8(),
            _ => 0,
        },
    }
}

/// s.replace(/\n\s*\n+/g, '\n'), one pass: each newline that is followed by a whitespace run with a newline
/// in it becomes one newline (the run is taken up to its last newline).
pub fn collapse_blank_lines(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut copied = 0;
    let mut i = 0;
    while let Some(off) = s[i..].find('\n') {
        let nl = i + off;
        let mut j = nl + 1;
        let mut last_nl = None;
        loop {
            let w = ws_len_at(s, j);
            if w == 0 {
                break;
            }
            if b[j] == b'\n' {
                last_nl = Some(j);
            }
            j += w;
        }
        i = match last_nl {
            Some(l) => {
                out.push_str(&s[copied..nl]);
                out.push('\n');
                copied = l + 1;
                l + 1
            }
            None => nl + 1,
        };
    }
    out.push_str(&s[copied..]);
    out
}

/// Removes the JS whitespace at both ends of s, in place
pub fn trim_in_place(s: &mut String) {
    let kept = trim(s).len();
    let lead = s.len() - trim_start(s).len();
    s.truncate(lead + kept);
    s.drain(..lead);
}

/// Trims the JS whitespace at both ends of out[start..] in place (the text the children just wrote).
/// Returns true when nothing is left.
pub fn trim_tail(out: &mut String, start: usize) -> bool {
    let tail = &out[start..];
    let lead = tail.len() - trim_start(tail).len();
    let kept = trim(&tail[lead..]).len();
    let keep_end = start + lead + kept;
    out.truncate(keep_end);
    out.drain(start..start + lead);
    kept == 0
}

/// The decimal digits of n
fn push_int(out: &mut String, n: i64) {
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
        out.push('-');
    }
    for &d in &buf[i..] {
        out.push(d as char);
    }
}

/// The output of a value written as text: undefined and null are nothing
fn text_value_write(out: &mut String, v: &Value, esc: bool) -> CR<()> {
    let push = |out: &mut String, s: &str| if esc { esc_into(out, s) } else { out.push_str(s) };
    match v {
        Value::Undef | Value::Null => {}
        // an integer prints as its digits (JS String(-0) is "0", as i64 gives)
        Value::Num(n) if n.fract() == 0.0 && n.abs() < 9.0e15 => push_int(out, *n as i64),
        Value::Str(s) => push(out, &**s),
        other => push(out, to_str(other)?.as_str()),
    }
    Ok(())
}

impl<'e> Compiler<'e> {
    pub fn line_of(&self, idx: i64) -> Option<usize> {
        if idx < 0 {
            return None;
        }
        let i = idx as usize;
        Some(1 + self.nl.partition_point(|&p| p < i))
    }

    pub fn fail<T>(&self, tag: &str, msg: &str, el: Option<(usize, usize)>, fix: Option<&str>) -> CR<T> {
        let line = el.and_then(|(d, n)| self.line_of(self.docs[d].start(n)));
        Err(fail_diag(tag, msg, line, fix))
    }

    pub fn warn(&mut self, tag: &str, msg: &str, el: Option<(usize, usize)>, fix: Option<&str>) {
        let line = el.and_then(|(d, n)| self.line_of(self.docs[d].start(n)));
        let hint = fix.map(|f| format!(" — fix: {}", f)).unwrap_or_default();
        self.warnings.push(Diag { message: format!("<{}>: {}{}", tag, msg, hint), line, tag: Some(tag.to_string()), fix: fix.map(|s| s.to_string()) });
    }

    pub fn tick(&mut self) -> CR<()> {
        self.cx.tick().map_err(|e| ex_diag(e, None))
    }

    /// Parsed expression, cached per source text (a parse error is cached too).
    pub fn ev(&mut self, expr_src: &str, scope: &Scope) -> CR<Value> {
        let parsed = self.parsed(expr_src);
        // a scope name that is not a valid parameter name makes every expression a SyntaxError
        if self.bad_names > 0 {
            for (k, _) in scope.iter() {
                if let Some(msg) = bad_param(k) {
                    return Err(ex_diag(Ex::Js(msg), Some(expr_src)));
                }
            }
        }
        match &*parsed {
            Err(m) => Err(ex_diag(Ex::Js(m.clone()), Some(expr_src))),
            Ok(ast) => eval::eval(ast, scope, &mut self.cx).map_err(|e| ex_diag(e, Some(expr_src))),
        }
    }

    /// The parsed expression for this text. Looked up by the address of the text first (the text is compared
    /// on a hit, so a reused address cannot give a wrong result), then by the text itself.
    fn parsed(&mut self, expr_src: &str) -> Rc<Result<Expr, String>> {
        let key = (expr_src.as_ptr() as usize, expr_src.len());
        if let Some((text, p)) = self.expr_by_addr.get(&key) {
            if &**text == expr_src {
                return Rc::clone(p);
            }
        }
        let (text, p) = match self.expr_cache.get_key_value(expr_src) {
            Some((t, p)) => (Rc::clone(t), Rc::clone(p)),
            None => {
                let text: Rc<str> = Rc::from(expr_src);
                let p = Rc::new(expr::parse_expression(expr_src));
                self.expr_cache.insert(Rc::clone(&text), Rc::clone(&p));
                (text, p)
            }
        };
        self.expr_by_addr.insert(key, (text, Rc::clone(&p)));
        p
    }

    /// Binds k in a scope; the name is checked once, when it is first added
    pub fn bind(&mut self, scope: &mut Scope, k: &str, v: Value) {
        if set_scope(scope, k, v) && bad_param(k).is_some() {
            self.bad_names += 1;
        }
    }

    /// Appends the text of s with each {expr} replaced by its value (undefined and null are empty).
    /// In a text node (esc) the values are escaped and the output limit is checked as it grows.
    fn fill(&mut self, s: &str, scope: &Scope, out: &mut String, esc: bool) -> CR<()> {
        let mut last = 0;
        while let Some((a, b, e)) = find_expr(s, last) {
            out.push_str(&s[last..a]);
            let v = self.ev(e, scope)?;
            text_value_write(out, &v, esc)?;
            if esc && out.len() > MAX_OUTPUT {
                return Err(output_limit());
            }
            last = b;
        }
        out.push_str(&s[last..]);
        Ok(())
    }

    /// val(s, scope): a lone {expr} keeps its type; otherwise text with the expressions filled in.
    pub fn val(&mut self, s: &str, scope: &Scope) -> CR<Value> {
        if let Some(e) = lone_expr(s) {
            return self.ev(e, scope);
        }
        if !s.contains('{') {
            return Ok(Value::Str(Rc::from(s)));
        }
        let mut out = String::with_capacity(s.len());
        self.fill(s, scope, &mut out, false)?;
        Ok(Value::Str(Rc::from(out.as_str())))
    }

    /// textIn(s, scope): text with each {expr} escaped, appended to out
    pub fn text_in(&mut self, s: &str, scope: &Scope, out: &mut String) -> CR<()> {
        if !s.contains('{') {
            out.push_str(s);
            return Ok(());
        }
        self.fill(s, scope, out, true)
    }

    /// The attributes of an element as raw source values (shared, not copied)
    pub fn raw_attrs(&self, el: (usize, usize)) -> Raw {
        self.docs[el.0].attributes(el.1)
    }

    /// A(el, scope): warns about unknown attributes of Reel tags, then evaluates every attribute.
    pub fn a<'r>(&mut self, el: (usize, usize), scope: &Scope, raw: &'r [(String, String)]) -> CR<Attrs<'r>> {
        let d = Rc::clone(&self.docs[el.0]);
        let tag = d.tag(el.1);
        if let Some(known) = known_attrs(tag) {
            for (k, _) in raw.iter() {
                if known.contains(&k.as_str()) || k.starts_with("data-") || k.starts_with("aria-") {
                    continue;
                }
                if let Some(m) = suggest_match(k, known, 2) {
                    self.warn(tag, &format!("unknown attribute \"{}\" (did you mean \"{}\"?)", k, m), Some(el), Some(&format!("rename \"{}\" to \"{}\"", k, m)));
                }
            }
        }
        let mut out = Vec::with_capacity(raw.len());
        for (k, v) in raw.iter() {
            let val = self.val(v, scope)?;
            out.push((k.as_str(), val));
        }
        Ok(out)
    }

    /// kids(el, scope): renders children in order; let/data/if/else act on the siblings after them.
    pub fn kids(&mut self, doc: usize, children: &[usize], scope: &Scope, out: &mut String) -> CR<()> {
        let d = Rc::clone(&self.docs[doc]);
        // a copy of the scope is made only when a let or data changes it
        let mut owned: Option<Scope> = None;
        let mut last_if: Option<bool> = None;
        for &n in children {
            let local: &Scope = owned.as_ref().unwrap_or(scope);
            if !d.is_elem(n) {
                self.text_in(d.raw(n), local, out)?;
                continue;
            }
            match d.tag(n) {
                "let" => {
                    let raw = d.attributes(n);
                    let Some(name) = raw_get(&raw, "name").filter(|s| !s.is_empty()) else {
                        return self.fail("let", "needs name", Some((doc, n)), Some("add name=\"x\""));
                    };
                    let value = raw_get(&raw, "value").unwrap_or("");
                    let v = self.val(value, local)?;
                    self.bind(owned.get_or_insert_with(|| scope.clone()), name, v);
                }
                "data" => {
                    let raw = d.attributes(n);
                    let src = raw_get(&raw, "src").filter(|s| !s.is_empty());
                    let as_ = raw_get(&raw, "as").filter(|s| !s.is_empty());
                    let (Some(src), Some(as_)) = (src, as_) else {
                        return self.fail("data", "needs src and as", Some((doc, n)), Some("add src=\"data.json\" as=\"name\""));
                    };
                    let text = self.read_rel("data", src)?;
                    match json::parse(&text) {
                        Ok(v) => self.bind(owned.get_or_insert_with(|| scope.clone()), as_, v),
                        Err(m) => return self.fail("data", &format!("{}: {}", src, m), Some((doc, n)), None),
                    }
                }
                "if" => {
                    let raw = d.attributes(n);
                    let Some(test) = raw_get(&raw, "test").filter(|s| !s.is_empty()) else {
                        return self.fail("if", "needs test=\"expression\"", Some((doc, n)), None);
                    };
                    let cond = self.ev(test, local)?.truthy();
                    last_if = Some(cond);
                    if cond {
                        self.kids(doc, d.kids(n), local, out)?;
                    }
                    continue;
                }
                "else" => {
                    if last_if.is_none() {
                        return self.fail("else", "must come right after an <if>", Some((doc, n)), None);
                    }
                    if last_if == Some(false) {
                        self.kids(doc, d.kids(n), local, out)?;
                    }
                }
                _ => self.node(doc, n, local, out)?,
            }
            last_if = None;
            if out.len() > MAX_OUTPUT {
                return Err(output_limit());
            }
        }
        Ok(())
    }

    /// readRel(tag, file): the text of a file under the Reel root (never outside it)
    pub fn read_rel(&mut self, tag: &str, file: &str) -> CR<String> {
        let Some(f) = normalize(file) else {
            return Err(fail_diag(tag, &format!("{} is outside the Reel folder", file), None, Some("keep imports and data inside the page's folder")));
        };
        let rel = if self.root.is_empty() { f } else if f.is_empty() { self.root.clone() } else { format!("{}/{}", self.root, f) };
        match self.env.read(&rel) {
            Some(t) => Ok(t),
            None => Err(fail_diag(tag, &format!("{} not found", file), None, None)),
        }
    }

    /// node(n, scope): one child that is not let/data/if/else
    pub fn node(&mut self, doc: usize, n: usize, scope: &Scope, out: &mut String) -> CR<()> {
        if !self.docs[doc].is_elem(n) {
            let d = Rc::clone(&self.docs[doc]);
            return self.text_in(d.raw(n), scope, out);
        }
        self.tick()?;
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            self.depth -= 1;
            return self.fail("reel", &format!("elements are nested more than {} levels deep (is a component using itself?)", MAX_DEPTH), Some((doc, n)), None);
        }
        let r = self.node_inner(doc, n, scope, out);
        self.depth -= 1;
        r
    }

    fn node_inner(&mut self, doc: usize, n: usize, scope: &Scope, out: &mut String) -> CR<()> {
        let d = Rc::clone(&self.docs[doc]);
        let t = d.tag(n);
        let known = tags::lookup(t);
        if let Some(Some(f)) = known {
            return f(self, (doc, n), scope, out);
        }
        if self.components.contains_key(t) {
            return self.component(doc, n, scope, out);
        }
        if known.is_none() && !t.contains('-') {
            if let Some(m) = suggest_match(t, crate::gen::REEL_TAGS, 2) {
                self.warn(t, &format!("unknown tag <{}> (did you mean <{}>?)", t, m), Some((doc, n)), Some(&format!("use <{}> or a standard HTML tag", m)));
            }
        }
        self.element(doc, n, scope, out)
    }

    /// Plain HTML: rebuilt so {expressions} work; motion attributes become data-*.
    pub fn element(&mut self, doc: usize, n: usize, scope: &Scope, out: &mut String) -> CR<()> {
        let d = Rc::clone(&self.docs[doc]);
        let t = d.tag(n);
        if lower_in(t, RAW) {
            out.push_str(&d.to_source(n));
            return Ok(());
        }
        let raw = d.attributes(n);
        let moving = raw.iter().any(|(k, _)| k == "from" || k == "to" || k == "parallax");
        out.push('<');
        out.push_str(t);
        for (k, v) in raw.iter() {
            if k == "split" {
                let val = self.val(v, scope)?;
                attr_write(out, "", "data-split", &val)?;
                continue;
            }
            if k == "snap" {
                let sv = if v.is_empty() { Value::Bool(true) } else { self.val(v, scope)? };
                attr_write(out, "", "data-snap", &Value::Bool(true))?;
                if !matches!(sv, Value::Bool(true) | Value::Undef) {
                    attr_write(out, "", "data-snap-points", &sv)?;
                }
                continue;
            }
            let pfx = if moving && MOTION.contains(&k.as_str()) { "data-" } else { "" };
            if v.is_empty() {
                attr_write(out, pfx, k, &Value::Bool(true))?;
            } else if !v.contains('{') {
                attr_str_write(out, pfx, k, v);
            } else {
                let val = self.val(v, scope)?;
                attr_write(out, pfx, k, &val)?;
            }
        }
        if lower_in(t, VOID) {
            out.push_str(" />");
            return Ok(());
        }
        out.push('>');
        self.kids(doc, d.kids(n), scope, out)?;
        out.push_str("</");
        out.push_str(t);
        out.push('>');
        Ok(())
    }

    /// A component use: its props become the scope, its children the <slot/>.
    pub fn component(&mut self, doc: usize, n: usize, scope: &Scope, out: &mut String) -> CR<()> {
        let d = Rc::clone(&self.docs[doc]);
        let Some(c) = self.components.get(d.tag(n)).cloned() else {
            return Ok(());
        };
        let cdoc = Rc::clone(&self.docs[c.doc]);
        let mut inner_scope = scope.clone();
        for p in &c.props {
            self.bind(&mut inner_scope, p, Value::Undef);
        }
        let raw = d.attributes(n);
        for (k, v) in raw.iter() {
            let camel = camel_props(k);
            let val = if v.is_empty() { Value::Bool(true) } else { self.val(v, scope)? };
            self.bind(&mut inner_scope, &camel, val);
        }
        let mut slot = String::new();
        self.kids(doc, d.kids(n), scope, &mut slot)?;
        self.bind(&mut inner_scope, "__slot", Value::Str(Rc::from(slot.as_str())));
        self.kids(c.doc, cdoc.kids(c.node), &inner_scope, out)
    }
}

pub fn output_limit() -> Diag {
    Diag { message: format!("the page is over the {} MB output limit", MAX_OUTPUT / 1024 / 1024), line: None, tag: None, fix: None }
}

/// -(\w) becomes the upper-case letter (props="a-b" -> aB)
pub fn camel_props(k: &str) -> String {
    let c: Vec<char> = k.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        if c[i] == '-' && i + 1 < c.len() && (c[i + 1].is_ascii_alphanumeric() || c[i + 1] == '_') {
            out.push(c[i + 1].to_ascii_uppercase());
            i += 2;
        } else {
            out.push(c[i]);
            i += 1;
        }
    }
    out
}

/// Sets k in the scope (replacing the last entry of that name); true when a new entry was added
pub fn set_scope(scope: &mut Scope, k: &str, v: Value) -> bool {
    if let Some(slot) = scope.iter_mut().rev().find(|(n, _)| &**n == k) {
        slot.1 = v;
        false
    } else {
        scope.push((Rc::from(k), v));
        true
    }
}

/// Why a scope name cannot be a parameter of the JS function compile.js builds (None if it can):
/// V8's own message for each kind of bad parameter name.
fn bad_param(k: &str) -> Option<String> {
    let first = k.chars().next();
    if first.map(|c| c.is_ascii_digit()).unwrap_or(false) {
        return Some("Invalid or unexpected token".into());
    }
    let id_char = |c: char| c == '_' || c == '$' || c.is_ascii_alphanumeric() || (!c.is_ascii() && c.is_alphanumeric());
    if k.is_empty() || !k.chars().all(id_char) {
        return Some("Arg string terminates parameters early".into());
    }
    if k == "enum" {
        return Some("Unexpected reserved word".into());
    }
    if is_keyword(k) {
        return Some(format!("Unexpected token '{}'", k));
    }
    None
}

fn is_keyword(k: &str) -> bool {
    matches!(
        k,
        "break" | "case" | "catch" | "class" | "const" | "continue" | "debugger" | "default" | "delete" | "do" | "else" | "export" | "extends" | "false" | "finally" | "for" | "function" | "if" | "import" | "in" | "instanceof" | "new" | "null" | "return" | "super" | "switch" | "this" | "throw" | "true" | "try" | "typeof" | "var" | "void" | "while" | "with"
    )
}

/// editDistance: Levenshtein on UTF-16 units of the lower-cased strings
pub fn edit_distance(a: &str, b: &str) -> usize {
    let s: Vec<u16> = a.to_lowercase().encode_utf16().collect();
    let t: Vec<u16> = b.to_lowercase().encode_utf16().collect();
    let mut row: Vec<usize> = (0..=t.len()).collect();
    for i in 1..=s.len() {
        let mut next = vec![i; t.len() + 1];
        for j in 1..=t.len() {
            next[j] = (row[j] + 1).min(next[j - 1] + 1).min(row[j - 1] + if s[i - 1] == t[j - 1] { 0 } else { 1 });
        }
        row = next;
    }
    row[t.len()]
}

/// suggestMatch: the first candidate within maxd edits (not equal to the target), closest first
pub fn suggest_match(target: &str, cands: &[&str], maxd: usize) -> Option<String> {
    let mut best: Option<&str> = None;
    let mut best_d = maxd + 1;
    for c in cands {
        let d = edit_distance(target, c);
        if d > 0 && d < best_d {
            best = Some(c);
            best_d = d;
        }
    }
    best.map(|s| s.to_string())
}

/// The attributes a Reel tag accepts (None for names that are not Reel tags with attributes)
pub fn known_attrs(tag: &str) -> Option<&'static [&'static str]> {
    crate::gen::TAG_ATTRS.iter().find(|(t, _)| *t == tag).map(|(_, a)| *a)
}

/// text(el): el.text.trim()
pub fn text_of_el(c: &Compiler, el: (usize, usize)) -> String {
    trim(&c.docs[el.0].text(el.1)).to_string()
}

pub fn run(src: &str, root: &str, env: &dyn Env) -> Result<Output, Diag> {
    // UTF-16 units, as lineAt counts them: Doc::start is a UTF-16 index too (bytes when the source is ASCII)
    let nl: Vec<usize> = if src.is_ascii() {
        src.bytes().enumerate().filter(|(_, c)| *c == b'\n').map(|(i, _)| i).collect()
    } else {
        src.chars().scan(0usize, |u, c| { let at = *u; *u += c.len_utf16(); Some((at, c)) }).filter(|(_, c)| *c == '\n').map(|(i, _)| i).collect()
    };
    let mut c = Compiler {
        env,
        root: normalize(root).unwrap_or_default(),
        nl,
        docs: vec![],
        components: BTreeMap::new(),
        clips: vec![],
        dust: String::new(),
        nav: String::new(),
        theme: vec![],
        fonts: vec![],
        seo: Seo::default(),
        warnings: vec![],
        rx_budget: 200_000_000,
        cx: Ctx { steps: 0, max_steps: MAX_STEPS },
        depth: 0,
        expr_cache: Default::default(),
        expr_by_addr: Default::default(),
        bad_names: 0,
    };
    let body = c.compile_inner(src)?;
    Ok(Output { html: body, warnings: c.warnings })
}

impl<'e> Compiler<'e> {
    fn parse_doc(&mut self, src: &str) -> CR<usize> {
        let r = html::parse(src, MAX_DEPTH, &mut self.rx_budget);
        match r {
            Ok(d) => {
                self.docs.push(Rc::new(d));
                Ok(self.docs.len() - 1)
            }
            Err(m) => Err(Diag { message: m, line: None, tag: None, fix: None }),
        }
    }

    /// define(el): components and imports, in document order
    fn define(&mut self, doc: usize, el: usize, depth: usize) -> CR<()> {
        if depth > 32 {
            return Err(fail_diag("import", "imports nest too deeply (is an import importing itself?)", None, None));
        }
        let d = Rc::clone(&self.docs[doc]);
        for c in d.query_all(el, "component") {
            let raw = d.attributes(c);
            let Some(name) = raw_get(&raw, "name").filter(|s| !s.is_empty()) else {
                return self.fail("component", "needs name", Some((doc, c)), Some("add name=\"my-tag\""));
            };
            if self.is_reel_tag(name) {
                return self.fail("component", &format!("\"{}\" is already a Reel tag", name), Some((doc, c)), Some("pick a name that is not a built-in Reel tag"));
            }
            let props_src = raw_get(&raw, "props").unwrap_or("");
            let props: Vec<String> = props_src.split(',').map(|s| trim(s).to_string()).filter(|s| !s.is_empty()).collect();
            self.components.insert(name.to_string(), Rc::new(Comp { doc, node: c, props }));
        }
        for i in d.query_all(el, "import") {
            let raw = d.attributes(i);
            let Some(src) = raw_get(&raw, "src").filter(|s| !s.is_empty()) else {
                return self.fail("import", "needs src", Some((doc, i)), Some("add src=\"path/to/file.reel\""));
            };
            let text = self.read_rel("import", src)?;
            let d2 = self.parse_doc(&text)?;
            self.define(d2, ROOT, depth + 1)?;
        }
        Ok(())
    }

    fn is_reel_tag(&self, name: &str) -> bool {
        known_attrs(name).is_some() || tags::is_handled_tag(name)
    }

    fn compile_inner(&mut self, src: &str) -> CR<String> {
        let doc = self.parse_doc(src)?;
        let d = Rc::clone(&self.docs[doc]);
        let reel = d.kids(ROOT).iter().copied().find(|&n| d.is_named(n, "reel"));
        let Some(reel) = reel else {
            return Err(fail_diag("reel", "the file needs one <reel> root tag", None, Some("wrap the page in <reel title=\"...\">...</reel>")));
        };
        self.define(doc, reel, 0)?;
        let scope: Scope = vec![];
        let raw = self.raw_attrs((doc, reel));
        let a = self.a((doc, reel), &scope, &raw)?;
        if !attr_get(&a, "title").truthy() {
            return self.fail("reel", "needs title", Some((doc, reel)), Some("add title=\"Page title\" on <reel>"));
        }
        let mut body = String::with_capacity(src.len());
        self.kids(doc, d.kids(reel), &scope, &mut body)?;
        let mut body = collapse_blank_lines(&body);
        trim_in_place(&mut body);

        let mut bg = attr_get(&a, "bg");
        if matches!(&bg, Value::Str(s) if &**s == "auto") {
            let Some(first) = self.clips.first() else {
                return self.fail("reel", "bg=\"auto\" samples the first clip, but there is no <clip>", Some((doc, reel)), Some("add a <clip> or set bg=\"#000000\""));
            };
            let seq = to_str(&first.seq)?;
            bg = match self.env.edge_color(&seq) {
                Ok(c) => Value::Str(Rc::from(c.as_str())),
                Err(m) => return self.fail("reel", &m, Some((doc, reel)), None),
            };
        }

        // :root variables: bg ink dim accent display mono, then theme overrides
        let mut vars: Vec<(String, Value)> = vec![("bg".into(), bg.clone()), ("ink".into(), attr_get(&a, "ink")), ("dim".into(), attr_get(&a, "dim")), ("accent".into(), attr_get(&a, "accent")), ("display".into(), attr_get(&a, "display")), ("mono".into(), attr_get(&a, "mono"))];
        for (k, v) in &self.theme {
            match vars.iter_mut().find(|(n, _)| n == k) {
                Some(slot) => slot.1 = v.clone(),
                None => vars.push((k.clone(), v.clone())),
            }
        }
        let mut root_css = vec![];
        for (k, v) in &vars {
            if v.truthy() {
                root_css.push(format!("--{}: {};", k, to_str(v)?));
            }
        }
        let root_css = root_css.join(" ");

        let gfonts = if attr_get(&a, "fonts").truthy() {
            format!("<link rel=\"preconnect\" href=\"https://fonts.googleapis.com\" />\n  <link rel=\"preconnect\" href=\"https://fonts.gstatic.com\" crossorigin />\n  <link href=\"{}\" rel=\"stylesheet\" />\n  ", esc_s(&to_str(&attr_get(&a, "fonts"))?))
        } else {
            String::new()
        };

        let mut font_links = vec![];
        for f in &self.fonts {
            let s = to_str(&f.src)?;
            let ty = if ends_ci(&s, ".woff2") { Some("font/woff2") } else if ends_ci(&s, ".woff") { Some("font/woff") } else { None };
            let mut link = String::from("<link rel=\"preload\" as=\"font\"");
            attr_write(&mut link, "", "href", &f.src)?;
            if let Some(t) = ty {
                attr_str_write(&mut link, "", "type", t);
            }
            link.push_str(" crossorigin />");
            font_links.push(link);
        }
        let font_links = font_links.join("\n  ");

        let mut font_face = String::new();
        if !self.fonts.is_empty() {
            font_face.push_str("<style>");
            for f in &self.fonts {
                let s = to_str(&f.src)?;
                let fmt = if ends_ci(&s, ".woff2") { "woff2" } else if ends_ci(&s, ".woff") { "woff" } else { "truetype" };
                let family = if f.family.truthy() { to_str(&f.family)? } else { strip_ext(s.rsplit('/').next().unwrap_or("")) };
                let weight = if f.weight.truthy() { to_str(&f.weight)? } else { "400".into() };
                let style = if f.style.truthy() { to_str(&f.style)? } else { "normal".into() };
                font_face.push_str(&format!("@font-face{{font-family:{};src:url('{}') format('{}');font-weight:{};font-style:{};font-display:swap;}}", esc_s(&family), esc_s(&s), fmt, esc_s(&weight), esc_s(&style)));
            }
            font_face.push_str("</style>\n  ");
        }

        let mut seo_head = String::new();
        let seo = &self.seo;
        let seo_desc = seo.description.clone().filter(|v| v.truthy());
        let seo_image = seo.image.clone().filter(|v| v.truthy());
        let seo_canon = seo.canonical.clone().filter(|v| v.truthy());
        if let Some(d) = &seo_desc {
            seo_head.push_str(&format!("<meta name=\"description\" content=\"{}\" />\n  ", esc_s(&to_str(d)?)));
            seo_head.push_str(&format!("<meta property=\"og:description\" content=\"{}\" />\n  ", esc_s(&to_str(d)?)));
        } else if attr_get(&a, "description").truthy() {
            seo_head.push_str(&format!("<meta name=\"description\" content=\"{}\" />\n  ", esc_s(&to_str(&attr_get(&a, "description"))?)));
        }
        let has_seo = seo_desc.is_some() || seo_image.is_some() || seo_canon.is_some() || seo.jsonld.is_some() || seo.title.as_ref().map(|v| v.truthy()).unwrap_or(false);
        if has_seo {
            let t = match &seo.title {
                Some(t) if t.truthy() => t.clone(),
                _ => attr_get(&a, "title"),
            };
            seo_head.push_str(&format!("<meta property=\"og:title\" content=\"{}\" />\n  ", esc_s(&to_str(&t)?)));
        }
        if let Some(img) = &seo_image {
            seo_head.push_str(&format!("<meta property=\"og:image\" content=\"{}\" />\n  ", esc_s(&to_str(img)?)));
        }
        if let Some(c) = &seo_canon {
            let s = esc_s(&to_str(c)?);
            seo_head.push_str(&format!("<link rel=\"canonical\" href=\"{}\" />\n  ", s));
            seo_head.push_str(&format!("<meta property=\"og:url\" content=\"{}\" />\n  ", s));
        }
        if let Some(j) = &seo.jsonld {
            seo_head.push_str(&format!("<script type=\"application/ld+json\">{}</script>\n  ", j.replace('<', "\\u003c")));
        }
        let preload = match self.clips.first() {
            Some(c) => format!("<link rel=\"preload\" as=\"image\" href=\"/frames/{}/f_001.webp\" />\n  ", esc_s(&to_str(&c.seq)?)),
            None => String::new(),
        };

        let look = if attr_get(&a, "look").truthy() { attr_get(&a, "look") } else { Value::str("house") };
        let look_s = to_str(&look)?;
        if look_s != "none" && !LOOKS.contains(&look_s.as_str()) {
            return self.fail("reel", &format!("look=\"{}\" not found in runtime/looks", look_s), Some((doc, reel)), Some("use look=\"house\", look=\"none\", or add the css file"));
        }
        let mut imports = vec!["import { start } from 'reel/runtime';".to_string()];
        if look_s != "none" {
            imports.push(format!("import 'reel/looks/{}.css';", look_s));
        }
        if attr_get(&a, "css").truthy() {
            let css = to_str(&attr_get(&a, "css"))?;
            let css = css.strip_prefix("./").or_else(|| css.strip_prefix('/')).unwrap_or(&css).to_string();
            imports.push(format!("import '/{}';", css));
        }
        let imports = imports.join(" ");

        let lang = if attr_get(&a, "lang").truthy() { attr_get(&a, "lang") } else { Value::str("en") };
        let title = to_str(&attr_get(&a, "title"))?;
        let theme_meta = if bg.truthy() { format!("<meta name=\"theme-color\" content=\"{}\" />\n  ", esc_s(&to_str(&bg)?)) } else { String::new() };
        let font_links_part = if font_links.is_empty() { String::new() } else { format!("{}\n  ", font_links) };
        let root_style = if root_css.is_empty() { String::new() } else { format!("<style>:root {{ {} }}</style>", root_css) };
        let html = format!(
            "<!doctype html>\n<!-- generated by reel from index.reel: edit that file, not this one -->\n<html lang=\"{}\">\n<head>\n  <meta charset=\"utf-8\" />\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />\n  <title>{}</title>\n  {}{}{}{}{}{}{}\n</head>\n<body class=\"is-loading\">\n  {}\n  {}\n  <main>\n{}\n  </main>\n  <script type=\"module\">{} start();</script>\n</body>\n</html>\n",
            esc_s(&to_str(&lang)?),
            esc_s(&title),
            seo_head,
            theme_meta,
            gfonts,
            font_links_part,
            font_face,
            preload,
            root_style,
            self.dust,
            self.nav,
            body,
            imports,
        );
        if html.len() > MAX_OUTPUT {
            return Err(output_limit());
        }
        Ok(html)
    }
}

fn ends_ci(s: &str, suffix: &str) -> bool {
    s.len() >= suffix.len() && s.is_char_boundary(s.len() - suffix.len()) && s[s.len() - suffix.len()..].eq_ignore_ascii_case(suffix)
}

/// s.replace(/\.[^.]+$/, '')
fn strip_ext(s: &str) -> String {
    match s.rfind('.') {
        Some(i) if i + 1 < s.len() => s[..i].to_string(),
        _ => s.to_string(),
    }
}
