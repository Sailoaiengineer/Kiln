//! The compile walk: a port of compile.js (kids, node, element, components, page assembly).
//! Tag functions live in tags.rs. Evaluation order and warning order follow compile.js.
use crate::eval::{self, Ctx, Ex, Scope};
use crate::expr;
use crate::html::{self, Doc, ROOT};
use crate::json;
use crate::value::*;
use crate::tags::is_handled_tag;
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

/// HTML_TAGS as a set (one lookup per element)
pub fn is_html_tag(name: &str) -> bool {
    static SET: std::sync::OnceLock<std::collections::BTreeSet<&'static str>> = std::sync::OnceLock::new();
    SET.get_or_init(|| HTML_TAGS.iter().copied().collect()).contains(name)
}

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

/// Attributes after val(): (name, value) in JS order.
pub type Attrs = Vec<(String, Value)>;

pub fn attr_get(a: &Attrs, k: &str) -> Value {
    a.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone()).unwrap_or(Value::Undef)
}
pub fn attr_has(a: &Attrs, k: &str) -> bool {
    a.iter().any(|(n, _)| n == k)
}

pub struct Compiler<'e> {
    pub env: &'e dyn Env,
    pub root: String,
    /// char indexes of the newlines of the main source (for error lines)
    pub nl: Vec<usize>,
    pub docs: Vec<Doc>,
    pub components: BTreeMap<String, Comp>,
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
    pub expr_cache: expr::ExprCache,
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

/// JS truthiness of an attribute value
pub fn truthy(v: &Value) -> bool {
    v.truthy()
}

/// esc(): String(v ?? '') with & " < > escaped
pub fn esc_s(s: &str) -> String {
    if !s.contains(['&', '"', '<', '>']) {
        return s.to_string();
    }
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '"' => o.push_str("&quot;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            c => o.push(c),
        }
    }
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

/// attr(name, v): the attribute text, as compile.js builds it
pub fn attr(name: &str, v: &Value) -> CR<String> {
    Ok(match v {
        Value::Undef | Value::Null => String::new(),
        Value::Bool(false) => String::new(),
        Value::Bool(true) => [" ", name].concat(),
        Value::Str(s) => attr_s(name, s),
        other => attr_s(name, &to_str(other)?),
    })
}

pub fn attr_s(name: &str, v: &str) -> String {
    [" ", name, "=\"", &esc_s(v), "\""].concat()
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
    while i < b.len() {
        if b[i] == b'{' {
            if let Some(c) = s[i + 1..].chars().next() {
                if !crate::regex::is_ws(c) && c != '{' && c != '}' {
                    let body_start = i + 1;
                    let mut j = body_start + c.len_utf8();
                    while j < b.len() && b[j] != b'{' && b[j] != b'}' {
                        j += 1;
                    }
                    if j < b.len() && b[j] == b'}' {
                        return Some((i, j + 1, &s[body_start..j]));
                    }
                }
            }
        }
        i += 1;
    }
    None
}

/// s.replace(EXPR, f) for a function returning text
pub fn replace_expr(s: &str, mut f: impl FnMut(&str) -> CR<String>) -> CR<String> {
    if !s.contains('{') {
        return Ok(s.to_string());
    }
    let mut out = String::new();
    let mut last = 0;
    while let Some((a, b, e)) = find_expr(s, last) {
        out.push_str(&s[last..a]);
        out.push_str(&f(e)?);
        last = b;
    }
    out.push_str(&s[last..]);
    Ok(out)
}

/// JS whitespace split: /\s+/ with JS semantics for the empty string.
pub fn split_ws(s: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut in_ws = false;
    let mut any = false;
    for c in s.chars() {
        if crate::regex::is_ws(c) {
            if !in_ws {
                out.push(std::mem::take(&mut cur));
                in_ws = true;
            }
        } else {
            cur.push(c);
            in_ws = false;
        }
        any = true;
    }
    if !any {
        return vec![String::new()];
    }
    out.push(cur);
    out
}

/// s.replace(/\n\s*\n+/g, '\n')
pub fn collapse_blank_lines(s: &str) -> String {
    let c: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < c.len() {
        if c[i] == '\n' {
            // maximal whitespace run, then the last newline inside it
            let mut j = i + 1;
            let mut last_nl = None;
            let mut nl_count = 0;
            while j < c.len() && crate::regex::is_ws(c[j]) {
                if c[j] == '\n' {
                    last_nl = Some(j);
                    nl_count += 1;
                }
                j += 1;
            }
            if nl_count >= 1 {
                out.push('\n');
                i = last_nl.unwrap() + 1;
                continue;
            }
        }
        out.push(c[i]);
        i += 1;
    }
    out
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
        let parsed = match self.expr_cache.get(expr_src) {
            Some(p) => p.clone(),
            None => {
                let p = Rc::new(expr::parse_expression(expr_src));
                self.expr_cache.insert(expr_src.to_string(), p.clone());
                p
            }
        };
        // a scope name that is not a valid parameter name makes every expression a SyntaxError
        for (k, _) in scope.iter() {
            if let Some(msg) = bad_param(k) {
                return Err(ex_diag(Ex::Js(msg), Some(expr_src)));
            }
        }
        match &*parsed {
            Err(m) => Err(ex_diag(Ex::Js(m.clone()), Some(expr_src))),
            Ok(ast) => eval::eval(ast, scope, &mut self.cx).map_err(|e| ex_diag(e, Some(expr_src))),
        }
    }

    /// val(s, scope): a lone {expr} keeps its type; otherwise text with the expressions filled in.
    pub fn val(&mut self, s: &str, scope: &Scope) -> CR<Value> {
        if let Some(e) = lone_expr(s) {
            return self.ev(e, scope);
        }
        let mut err = None;
        let out = replace_expr(s, |e| match self.ev(e, scope) {
            Ok(Value::Undef) | Ok(Value::Null) => Ok(String::new()),
            Ok(v) => to_str(&v),
            Err(d) => {
                err = Some(d.clone());
                Err(d)
            }
        });
        match out {
            Ok(s) => Ok(Value::Str(JsStr::from(s))),
            Err(d) => Err(err.unwrap_or(d)),
        }
    }

    /// textIn(s, scope): text with each {expr} escaped
    pub fn text_in(&mut self, s: &str, scope: &Scope) -> CR<String> {
        replace_expr(s, |e| {
            let v = self.ev(e, scope)?;
            Ok(esc_s(&vstr(&v)?))
        })
    }

    /// Attributes of an element with their values decoded but not yet evaluated.
    pub fn raw_attrs(&mut self, el: (usize, usize)) -> CR<Rc<Vec<(String, String)>>> {
        Ok(self.docs[el.0].attributes(el.1))
    }

    /// A(el, scope): warns about unknown attributes of Reel tags, then evaluates every attribute.
    pub fn a(&mut self, el: (usize, usize), scope: &Scope) -> CR<Attrs> {
        let raw = self.raw_attrs(el)?;
        let tag = self.docs[el.0].tag(el.1).to_string();
        if let Some(known) = known_attrs(&tag) {
            for (k, _) in raw.iter() {
                if known.contains(&k.as_str()) || k.starts_with("data-") || k.starts_with("aria-") {
                    continue;
                }
                if let Some(m) = suggest_match(k, known, 2) {
                    self.warn(&tag, &format!("unknown attribute \"{}\" (did you mean \"{}\"?)", k, m), Some(el), Some(&format!("rename \"{}\" to \"{}\"", k, m)));
                }
            }
        }
        let mut out = vec![];
        for (k, v) in raw.iter() {
            let val = self.val(v, scope)?;
            out.push((k.clone(), val));
        }
        Ok(out)
    }

    /// The children of a node as node indexes.
    pub fn kids_of(&self, el: (usize, usize)) -> Vec<usize> {
        self.docs[el.0].kids(el.1).to_vec()
    }

    /// kids(el, scope): renders children in order; let/data/if/else act on the siblings after them.
    pub fn kids(&mut self, doc: usize, children: &[usize], scope: &Scope) -> CR<String> {
        let mut out = String::new();
        // a copy of the scope is made only when a let or data changes it
        let mut owned: Option<Scope> = None;
        let mut last_if: Option<bool> = None;
        for &n in children {
            let local: &Scope = owned.as_ref().unwrap_or(scope);
            let node_is_el = self.docs[doc].is_elem(n);
            if !node_is_el {
                let raw = self.docs[doc].raw(n);
                if raw.contains('{') {
                    let raw = raw.to_string();
                    out.push_str(&self.text_in(&raw, local)?);
                } else {
                    out.push_str(raw);
                }
                continue;
            }
            let t = self.docs[doc].tag(n).to_string();
            if t == "let" {
                let raw = self.raw_attrs((doc, n))?;
                let name = raw.iter().find(|(k, _)| k == "name").map(|(_, v)| v.clone());
                let Some(name) = name.filter(|s| !s.is_empty()) else {
                    return self.fail("let", "needs name", Some((doc, n)), Some("add name=\"x\""));
                };
                let value = raw.iter().find(|(k, _)| k == "value").map(|(_, v)| v.clone()).unwrap_or_default();
                let v = self.val(&value, local)?;
                set_scope(owned.get_or_insert_with(|| scope.clone()), &name, v);
            } else if t == "data" {
                let raw = self.raw_attrs((doc, n))?;
                let src = raw.iter().find(|(k, _)| k == "src").map(|(_, v)| v.clone()).filter(|s| !s.is_empty());
                let as_ = raw.iter().find(|(k, _)| k == "as").map(|(_, v)| v.clone()).filter(|s| !s.is_empty());
                let (Some(src), Some(as_)) = (src, as_) else {
                    return self.fail("data", "needs src and as", Some((doc, n)), Some("add src=\"data.json\" as=\"name\""));
                };
                let text = self.read_rel("data", &src)?;
                match json::parse(&text) {
                    Ok(v) => set_scope(owned.get_or_insert_with(|| scope.clone()), &as_, v),
                    Err(m) => return self.fail("data", &format!("{}: {}", src, m), Some((doc, n)), None),
                }
            } else if t == "if" {
                let raw = self.raw_attrs((doc, n))?;
                let test = raw.iter().find(|(k, _)| k == "test").map(|(_, v)| v.clone()).filter(|s| !s.is_empty());
                let Some(test) = test else {
                    return self.fail("if", "needs test=\"expression\"", Some((doc, n)), None);
                };
                let cond = self.ev(&test, local)?.truthy();
                last_if = Some(cond);
                if cond {
                    let kids = self.docs[doc].kids(n).to_vec();
                    out.push_str(&self.kids(doc, &kids, local)?);
                }
                continue;
            } else if t == "else" {
                if last_if.is_none() {
                    return self.fail("else", "must come right after an <if>", Some((doc, n)), None);
                }
                if last_if == Some(false) {
                    let kids = self.docs[doc].kids(n).to_vec();
                    out.push_str(&self.kids(doc, &kids, local)?);
                }
            } else {
                out.push_str(&self.node(doc, n, local)?);
            }
            last_if = None;
            if out.len() > MAX_OUTPUT {
                return Err(output_limit());
            }
        }
        Ok(out)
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
    pub fn node(&mut self, doc: usize, n: usize, scope: &Scope) -> CR<String> {
        if !self.docs[doc].is_elem(n) {
            let raw = self.docs[doc].raw(n).to_string();
            return self.text_in(&raw, scope);
        }
        self.tick()?;
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            self.depth -= 1;
            return self.fail("reel", &format!("elements are nested more than {} levels deep (is a component using itself?)", MAX_DEPTH), Some((doc, n)), None);
        }
        let r = self.node_inner(doc, n, scope);
        self.depth -= 1;
        r
    }

    fn node_inner(&mut self, doc: usize, n: usize, scope: &Scope) -> CR<String> {
        let t = self.docs[doc].tag(n).to_string();
        if is_handled_tag(&t) {
            if let Some(r) = self.tag_fn(&t, doc, n, scope) {
                return r;
            }
        }
        if self.components.contains_key(&t) {
            return self.component(doc, n, scope);
        }
        if !is_html_tag(&t) && !t.contains('-') {
            if let Some(m) = suggest_match(&t, crate::gen::REEL_TAGS, 2) {
                self.warn(&t, &format!("unknown tag <{}> (did you mean <{}>?)", t, m), Some((doc, n)), Some(&format!("use <{}> or a standard HTML tag", m)));
            }
        }
        self.element(doc, n, scope)
    }

    /// Plain HTML: rebuilt so {expressions} work; motion attributes become data-*.
    pub fn element(&mut self, doc: usize, n: usize, scope: &Scope) -> CR<String> {
        let t = self.docs[doc].tag(n).to_string();
        if lower_in(&t, RAW) {
            return Ok(self.docs[doc].to_source(n));
        }
        let raw = self.raw_attrs((doc, n))?;
        let moving = raw.iter().any(|(k, _)| k == "from" || k == "to" || k == "parallax");
        let mut attrs = String::new();
        for (k, v) in raw.iter() {
            if k == "split" {
                let val = self.val(v, scope)?;
                attrs.push_str(&attr("data-split", &val)?);
                continue;
            }
            if k == "snap" {
                let sv = if v.is_empty() { Value::Bool(true) } else { self.val(v, scope)? };
                if matches!(sv, Value::Bool(true) | Value::Undef) {
                    attrs.push_str(&attr("data-snap", &Value::Bool(true))?);
                } else {
                    attrs.push_str(&attr("data-snap", &Value::Bool(true))?);
                    attrs.push_str(&attr("data-snap-points", &sv)?);
                }
                continue;
            }
            let name = if moving && MOTION.contains(&k.as_str()) { ["data-", k].concat() } else { k.clone() };
            let val = if v.is_empty() { Value::Bool(true) } else { self.val(v, scope)? };
            attrs.push_str(&attr(&name, &val)?);
        }
        if lower_in(&t, VOID) {
            return Ok(format!("<{}{} />", t, attrs));
        }
        let kids = self.kids_of((doc, n));
        let inner = self.kids(doc, &kids, scope)?;
        Ok(["<", &t, &attrs, ">", &inner, "</", &t, ">"].concat())
    }

    /// A component use: its props become the scope, its children the <slot/>.
    pub fn component(&mut self, doc: usize, n: usize, scope: &Scope) -> CR<String> {
        let t = self.docs[doc].tag(n).to_string();
        let (cdoc, cnode, props) = {
            let c = &self.components[&t];
            (c.doc, c.node, c.props.clone())
        };
        let mut inner_scope = scope.clone();
        for p in &props {
            set_scope(&mut inner_scope, p, Value::Undef);
        }
        let raw = self.raw_attrs((doc, n))?;
        for (k, v) in raw.iter() {
            let camel = camel_props(k);
            let val = if v.is_empty() { Value::Bool(true) } else { self.val(v, scope)? };
            set_scope(&mut inner_scope, &camel, val);
        }
        let kids = self.kids_of((doc, n));
        let slot = self.kids(doc, &kids, scope)?;
        set_scope(&mut inner_scope, "__slot", Value::Str(JsStr::from(slot)));
        let body = self.kids_of((cdoc, cnode));
        self.kids(cdoc, &body, &inner_scope)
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

pub fn set_scope(scope: &mut Scope, k: &str, v: Value) {
    if let Some(slot) = scope.iter_mut().rev().find(|(n, _)| &**n == k) {
        slot.1 = v;
    } else {
        scope.push((Rc::from(k), v));
    }
}

/// Why a scope name cannot be a parameter of the JS function compile.js builds (None if it can):
/// V8's own message for each kind of bad parameter name.
fn bad_param(k: &str) -> Option<String> {
    // every scope name is checked for each expression: the usual name (ASCII, not a keyword) is quick
    if !k.is_empty() && k.bytes().all(|c| c == b'_' || c == b'$' || c.is_ascii_alphanumeric()) && !k.as_bytes()[0].is_ascii_digit() {
        return match k {
            "enum" => Some("Unexpected reserved word".into()),
            "break" | "case" | "catch" | "class" | "const" | "continue" | "debugger" | "default" | "delete" | "do" | "else" | "export" | "extends" | "false" | "finally" | "for" | "function" | "if" | "import" | "in" | "instanceof" | "new" | "null" | "return" | "super" | "switch" | "this" | "throw" | "true" | "try" | "typeof" | "var" | "void" | "while" | "with" => Some(format!("Unexpected token '{}'", k)),
            _ => None,
        };
    }
    const KEYWORDS: &[&str] = &["break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "export", "extends", "false", "finally", "for", "function", "if", "import", "in", "instanceof", "new", "null", "return", "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with"];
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
    if KEYWORDS.contains(&k) {
        return Some(format!("Unexpected token '{}'", k));
    }
    None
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
    crate::value::trim(&c.docs[el.0].text(el.1)).to_string()
}

pub fn run(src: &str, root: &str, env: &dyn Env) -> Result<Output, Diag> {
    let nl: Vec<usize> = src.chars().enumerate().filter(|(_, c)| *c == '\n').map(|(i, _)| i).collect();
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
    };
    let body = c.compile_inner(src)?;
    Ok(Output { html: body, warnings: c.warnings })
}

impl<'e> Compiler<'e> {
    fn parse_doc(&mut self, src: &str) -> CR<usize> {
        let r = html::parse(src, MAX_DEPTH, &mut self.rx_budget);
        match r {
            Ok(d) => {
                self.docs.push(d);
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
        for c in self.docs[doc].query_all(el, "component") {
            let raw = self.raw_attrs((doc, c))?;
            let name = raw.iter().find(|(k, _)| k == "name").map(|(_, v)| v.clone()).filter(|s| !s.is_empty());
            let Some(name) = name else {
                return self.fail("component", "needs name", Some((doc, c)), Some("add name=\"my-tag\""));
            };
            if self.is_reel_tag(&name) {
                return self.fail("component", &format!("\"{}\" is already a Reel tag", name), Some((doc, c)), Some("pick a name that is not a built-in Reel tag"));
            }
            let props_src = raw.iter().find(|(k, _)| k == "props").map(|(_, v)| v.clone()).unwrap_or_default();
            let props: Vec<String> = props_src.split(',').map(|s| crate::value::trim(s).to_string()).filter(|s| !s.is_empty()).collect();
            self.components.insert(name, Comp { doc, node: c, props });
        }
        for i in self.docs[doc].query_all(el, "import") {
            let raw = self.raw_attrs((doc, i))?;
            let src = raw.iter().find(|(k, _)| k == "src").map(|(_, v)| v.clone()).filter(|s| !s.is_empty());
            let Some(src) = src else {
                return self.fail("import", "needs src", Some((doc, i)), Some("add src=\"path/to/file.reel\""));
            };
            let text = self.read_rel("import", &src)?;
            let d = self.parse_doc(&text)?;
            self.define(d, ROOT, depth + 1)?;
        }
        Ok(())
    }

    fn is_reel_tag(&self, name: &str) -> bool {
        known_attrs(name).is_some() || crate::tags::is_handled_tag(name)
    }

    fn compile_inner(&mut self, src: &str) -> CR<String> {
        let doc = self.parse_doc(src)?;
        let reel = self.docs[doc].kids(ROOT).iter().copied().find(|&n| self.docs[doc].is_named(n, "reel"));
        let Some(reel) = reel else {
            return Err(fail_diag("reel", "the file needs one <reel> root tag", None, Some("wrap the page in <reel title=\"...\">...</reel>")));
        };
        self.define(doc, reel, 0)?;
        let scope: Scope = vec![];
        let a = self.a((doc, reel), &scope)?;
        if !attr_get(&a, "title").truthy() {
            return self.fail("reel", "needs title", Some((doc, reel)), Some("add title=\"Page title\" on <reel>"));
        }
        let kids = self.kids_of((doc, reel));
        let body = self.kids(doc, &kids, &scope)?;
        let body = crate::value::trim(&collapse_blank_lines(&body)).to_string();

        let mut bg = attr_get(&a, "bg");
        if matches!(&bg, Value::Str(s) if &**s == "auto") {
            let Some(first) = self.clips.first() else {
                return self.fail("reel", "bg=\"auto\" samples the first clip, but there is no <clip>", Some((doc, reel)), Some("add a <clip> or set bg=\"#000000\""));
            };
            let seq = to_str(&first.seq)?;
            bg = match self.env.edge_color(&seq) {
                Ok(c) => Value::Str(JsStr::from(c)),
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
            font_links.push(format!("<link rel=\"preload\" as=\"font\"{}{} crossorigin />", attr("href", &f.src)?, match ty { Some(t) => attr_s("type", t), None => String::new() }));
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
