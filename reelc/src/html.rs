//! HTML tree builder: a port of the node-html-parser 9 parser Reel's compile.js uses
//! (PARSE = { comment: false, blockTextElements: script, style, pre, textarea }), including its
//! tag-closing tables, raw-text elements, unclosed-tag repair and attribute quirks.
//!
//! A Doc keeps one copy of the source, wrapped in the two frame tags node-html-parser adds. Nodes hold byte
//! ranges into that copy: tag names, text and raw attributes are borrowed slices, and attribute values are
//! decoded on first use. Every search is linear: tag, comment and CDATA ends come from memoised forward
//! scans (see Finder), and the regex VM runs only for the one tag shape scan_tag cannot decide.
use crate::entities::{self, Mode};
use crate::gen::{CLOSED_BY_CLOSE, CLOSED_BY_CLOSE_EXCEPT, CLOSED_BY_OPEN, TAG_NAME_CHARS};
use crate::regex::{alt, ch, class, group, is_ws, lazy, opt, plus, range, seq, star, Item, Regex, RegexError};
use std::cell::OnceCell;
use std::collections::HashMap;
use std::rc::Rc;

pub const ROOT: usize = 0;
const NONE: usize = usize::MAX;
const OPEN: &str = "<documentfragmentcontainer>";
const CLOSE: &str = "</documentfragmentcontainer>";
const FRAMEFLAG: &str = "documentfragmentcontainer";
/// node-html-parser's VoidTag list
const VOID_LIST: &[&str] = &["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"];

/// A byte range in Doc::data
type Span = (usize, usize);

/// A tree node: an element (tag, raw attributes, children) or a text node (raw text). The root has no tag.
struct Node {
    element: bool,
    /// the tag name as written (elements)
    tag: Span,
    /// the interned name (see Names); usize::MAX for text and the root
    id: usize,
    /// the attribute source after the tag name, without its first (whitespace) char
    raw_attrs: Span,
    /// the raw text (text nodes)
    text: Span,
    kids: Vec<usize>,
    parent: usize,
    /// UTF-16 index of the tag in its source, -1 when unknown (compile.js's range[0])
    start: i64,
    /// decoded attributes, computed on first use
    attrs: OnceCell<Rc<Vec<(String, String)>>>,
}

impl Node {
    fn root() -> Node {
        Node { element: false, tag: (0, 0), id: NONE, raw_attrs: (0, 0), text: (0, 0), kids: vec![], parent: NONE, start: 0, attrs: OnceCell::new() }
    }
    fn text(text: Span) -> Node {
        Node { element: false, tag: (0, 0), id: NONE, raw_attrs: (0, 0), text, kids: vec![], parent: NONE, start: -1, attrs: OnceCell::new() }
    }
    fn element(tag: Span, id: usize, raw_attrs: Span, start: i64) -> Node {
        Node { element: true, tag, id, raw_attrs, text: (0, 0), kids: vec![], parent: NONE, start, attrs: OnceCell::new() }
    }
}

pub struct Doc {
    data: String,
    nodes: Vec<Node>,
}

impl Doc {
    fn span(&self, s: Span) -> &str {
        &self.data[s.0..s.1]
    }

    /// The element's attributes: decoded values, in JS object order.
    pub fn attributes(&self, idx: usize) -> Rc<Vec<(String, String)>> {
        self.nodes[idx]
            .attrs
            .get_or_init(|| {
                let mut entries: Vec<(String, String)> = raw_attributes(self.span(self.nodes[idx].raw_attrs))
                    .into_iter()
                    .map(|(k, v)| (k.to_string(), entities::decode(v.unwrap_or(""), Mode::Attribute).into_owned()))
                    .collect();
                if entries.iter().any(|(k, _)| is_array_index(k)) {
                    entries = js_key_order(&entries);
                }
                Rc::new(entries)
            })
            .clone()
    }

    pub fn tag(&self, idx: usize) -> &str {
        self.span(self.nodes[idx].tag)
    }

    /// raw text of a text node ("" for elements)
    pub fn raw(&self, idx: usize) -> &str {
        self.span(self.nodes[idx].text)
    }

    pub fn kids(&self, idx: usize) -> &[usize] {
        &self.nodes[idx].kids
    }

    /// UTF-16 index of the tag in the source (-1 when unknown)
    pub fn start(&self, idx: usize) -> i64 {
        self.nodes[idx].start
    }

    pub fn is_elem(&self, idx: usize) -> bool {
        self.nodes[idx].element
    }

    /// node.rawTagName === name (text nodes have "")
    pub fn is_named(&self, idx: usize, name: &str) -> bool {
        self.nodes[idx].element && self.tag(idx) == name
    }

    /// Descendants (document order) whose lowercased tag name equals `name` (css-select tag selector).
    pub fn query_all(&self, idx: usize, name: &str) -> Vec<usize> {
        let mut out = vec![];
        let mut stack: Vec<usize> = self.nodes[idx].kids.iter().rev().copied().collect();
        while let Some(n) = stack.pop() {
            if self.nodes[n].element {
                if is_lower_of(name, self.tag(n)) {
                    out.push(n);
                }
                stack.extend(self.nodes[n].kids.iter().rev().copied());
            }
        }
        out
    }

    /// node.rawText: text nodes raw, <br> is "\n".
    pub fn raw_text(&self, idx: usize) -> String {
        let n = &self.nodes[idx];
        if !n.element {
            return self.raw(idx).to_string();
        }
        if self.tag(idx).eq_ignore_ascii_case("br") {
            return "\n".into();
        }
        n.kids.iter().map(|&k| self.raw_text(k)).collect()
    }

    /// node.text (textOf): entities decoded, <br> is "\n", raw text elements are not decoded.
    pub fn text(&self, idx: usize) -> String {
        let n = &self.nodes[idx];
        if n.element {
            if is_raw_text_el(self.tag(idx)) {
                return self.raw_text(idx);
            }
            if self.tag(idx).eq_ignore_ascii_case("br") {
                return "\n".into();
            }
        }
        let mut text = String::new();
        let mut raw = String::new();
        for &k in &n.kids {
            if self.nodes[k].element {
                text.push_str(&entities::decode(&raw, Mode::Legacy));
                text.push_str(&self.text(k));
                raw.clear();
            } else {
                raw.push_str(self.raw(k));
            }
        }
        text.push_str(&entities::decode(&raw, Mode::Legacy));
        text
    }

    /// toString() of an element as node-html-parser serialises it (used for raw-text elements).
    pub fn to_source(&self, idx: usize) -> String {
        let n = &self.nodes[idx];
        if !n.element {
            return self.raw(idx).to_string();
        }
        let raw_attrs = self.span(n.raw_attrs);
        let attrs = if raw_attrs.is_empty() { String::new() } else { format!(" {}", raw_attrs) };
        let tag = self.tag(idx);
        if is_void(&tag.to_lowercase()) {
            return format!("<{}{}>", tag, attrs);
        }
        let inner: String = n.kids.iter().map(|&k| self.to_source(k)).collect();
        format!("<{}{}>{}</{}>", tag, attrs, inner, tag)
    }
}

// ---- name tests (node-html-parser's tables and its case rules) ----

/// rawTagName-based void test: the list entry as written or in upper case (no other case matches)
fn is_void(name: &str) -> bool {
    VOID_LIST.iter().any(|v| *v == name || (v.len() == name.len() && v.bytes().zip(name.bytes()).all(|(a, b)| a.to_ascii_uppercase() == b)))
}

fn is_block_text(name: &str) -> bool {
    ["script", "style", "pre", "textarea"].iter().any(|v| v.eq_ignore_ascii_case(name))
}

fn is_raw_text_el(name: &str) -> bool {
    name.eq_ignore_ascii_case("script") || name.eq_ignore_ascii_case("style")
}

fn js_ws_only(s: &str) -> bool {
    s.chars().all(is_ws)
}

/// key === tag.toUpperCase()
fn is_upper_of(key: &str, tag: &str) -> bool {
    if tag.is_ascii() {
        key.len() == tag.len() && key.bytes().zip(tag.bytes()).all(|(k, t)| k == t.to_ascii_uppercase())
    } else {
        key == tag.to_uppercase()
    }
}

/// key === tag.toLowerCase()
fn is_lower_of(key: &str, tag: &str) -> bool {
    if tag.is_ascii() {
        key.len() == tag.len() && key.bytes().zip(tag.bytes()).all(|(k, t)| k == t.to_ascii_lowercase())
    } else {
        key == tag.to_lowercase()
    }
}

/// a.toLowerCase() === b.toLowerCase()
fn same_lower(a: &str, b: &str) -> bool {
    if a.is_ascii() && b.is_ascii() {
        a.eq_ignore_ascii_case(b)
    } else {
        a.to_lowercase() == b.to_lowercase()
    }
}

/// a.toUpperCase() === b.toUpperCase()
fn same_upper(a: &str, b: &str) -> bool {
    if a.is_ascii() && b.is_ascii() {
        a.eq_ignore_ascii_case(b)
    } else {
        a.to_uppercase() == b.to_uppercase()
    }
}

/// The list of the last entry whose key matches (the tables are maps: a repeated key keeps its last list).
fn table_list(table: &'static [(&'static str, &'static [&'static str])], key: impl Fn(&str) -> bool) -> Option<&'static [&'static str]> {
    table.iter().rev().find(|(k, _)| key(k)).map(|(_, list)| *list)
}

fn tag_of<'a>(data: &'a str, n: &Node) -> &'a str {
    &data[n.tag.0..n.tag.1]
}

/// An array index key (0 .. 2^32 - 2), which JS objects keep first, in ascending order.
fn is_array_index(k: &str) -> bool {
    !k.is_empty() && k.bytes().all(|b| b.is_ascii_digit()) && (k == "0" || !k.starts_with('0')) && k.parse::<u64>().map(|n| n < 4294967295).unwrap_or(false)
}

/// JS object key order: array-index keys ascending first, then the rest in insertion order.
pub fn js_key_order<T: Clone>(entries: &[(String, T)]) -> Vec<(String, T)> {
    let mut idx: Vec<(u64, (String, T))> = entries.iter().filter(|(k, _)| is_array_index(k)).map(|(k, v)| (k.parse().unwrap(), (k.clone(), v.clone()))).collect();
    idx.sort_by_key(|(n, _)| *n);
    let mut out: Vec<(String, T)> = idx.into_iter().map(|(_, e)| e).collect();
    out.extend(entries.iter().filter(|(k, _)| !is_array_index(k)).cloned());
    out
}

/// FNV-1a: a cheap hash for the short names the tree builder interns.
#[derive(Default)]
struct Fnv(u64);

impl std::hash::Hasher for Fnv {
    fn write(&mut self, bytes: &[u8]) {
        let mut h = if self.0 == 0 { 0xcbf2_9ce4_8422_2325 } else { self.0 };
        for &b in bytes {
            h = (h ^ b as u64).wrapping_mul(0x0100_0000_01b3);
        }
        self.0 = h;
    }
    fn finish(&self) -> u64 {
        self.0
    }
}

/// What the tree builder asks about a tag name, worked out once per distinct name.
struct NameInfo {
    /// CLOSED_BY_OPEN[name]: the open tags this one closes
    opens: Option<&'static [&'static str]>,
    /// CLOSED_BY_CLOSE[name.toUpperCase()]: the closing tags that close this one
    closes: Option<&'static [&'static str]>,
    /// CLOSED_BY_CLOSE_EXCEPT[name.toLowerCase()]
    except: Option<&'static [&'static str]>,
    void: bool,
    block_text: bool,
}

/// Tag names interned for one parse: equal names have one id, so the tree builder compares ids.
struct Names<'a> {
    ids: std::collections::HashMap<&'a str, usize, std::hash::BuildHasherDefault<Fnv>>,
    infos: Vec<NameInfo>,
}

impl<'a> Names<'a> {
    fn new() -> Names<'a> {
        Names { ids: Default::default(), infos: vec![] }
    }

    fn id(&mut self, name: &'a str) -> usize {
        if let Some(&id) = self.ids.get(name) {
            return id;
        }
        self.infos.push(NameInfo {
            opens: table_list(CLOSED_BY_OPEN, |k| k == name),
            closes: table_list(CLOSED_BY_CLOSE, |k| is_upper_of(k, name)),
            except: table_list(CLOSED_BY_CLOSE_EXCEPT, |k| is_lower_of(k, name)),
            void: is_void(name),
            block_text: is_block_text(name),
        });
        let id = self.infos.len() - 1;
        self.ids.insert(name, id);
        id
    }
}

fn charge(budget: &mut u64, steps: usize) -> Result<(), String> {
    if (steps as u64) > *budget {
        return Err(budget_msg());
    }
    *budget -= steps as u64;
    Ok(())
}

fn budget_msg() -> String {
    "markup is too complex to parse (regex step limit)".to_string()
}

// ---- scanning primitives (memchr-style word loops; std only) ----

/// The first `b` at or after `from`, a word at a time.
fn find_byte(b: u8, hay: &[u8], from: usize) -> Option<usize> {
    const LO: u64 = 0x0101_0101_0101_0101;
    const HI: u64 = 0x8080_8080_8080_8080;
    let pat = LO * b as u64;
    let mut i = from;
    while i + 8 <= hay.len() {
        let w = u64::from_le_bytes(hay[i..i + 8].try_into().unwrap()) ^ pat;
        let zero = w.wrapping_sub(LO) & !w & HI;
        if zero != 0 {
            return Some(i + (zero.trailing_zeros() / 8) as usize);
        }
        i += 8;
    }
    (i..hay.len()).find(|&j| hay[j] == b)
}

/// The first occurrence of `needle` (not empty) at or after `from`.
fn find_str(hay: &str, needle: &str, from: usize) -> Option<usize> {
    let h = hay.as_bytes();
    let nd = needle.as_bytes();
    let mut i = from;
    while let Some(p) = find_byte(nd[0], h, i) {
        if h[p..].starts_with(nd) {
            return Some(p);
        }
        i = p + 1;
    }
    None
}

/// The first occurrence of a needle at or after a position, memoised: when the queries move forward, a run of
/// queries scans the source once in total, and a miss is remembered too.
struct Finder {
    needle: &'static str,
    scanned_from: usize,
    found: Option<usize>,
    scanned: bool,
}

impl Finder {
    fn new(needle: &'static str) -> Finder {
        Finder { needle, scanned_from: 0, found: None, scanned: false }
    }

    fn next(&mut self, hay: &str, from: usize) -> Option<usize> {
        let known = self.scanned && from >= self.scanned_from && self.found.map_or(true, |p| p >= from);
        if !known {
            self.found = find_str(hay, self.needle, from);
            self.scanned_from = from;
            self.scanned = true;
        }
        self.found
    }
}

/// Byte position after the run of tag-name chars that starts at `j`.
fn tag_name_end(data: &str, mut j: usize) -> usize {
    for c in data[j..].chars() {
        if !is_tag_name_char(c) {
            break;
        }
        j += c.len_utf8();
    }
    j
}

fn is_tag_name_char(c: char) -> bool {
    static ASCII: std::sync::OnceLock<[bool; 128]> = std::sync::OnceLock::new();
    let table = ASCII.get_or_init(|| {
        let mut t = [false; 128];
        for (a, b) in TAG_NAME_CHARS {
            for x in *a..=(*b).min(127) {
                t[x as usize] = true;
            }
        }
        t
    });
    if (c as u32) < 128 {
        table[c as usize]
    } else {
        TAG_NAME_CHARS.iter().any(|(a, b)| (*a..=*b).contains(&(c as u32)))
    }
}

// ---- markup scanning ----

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    Comment,
    Cdata,
    Tag,
}

/// One markup match. For a tag, the fields are the pattern's groups: `end_slash` is the "/" after "<", `name` the
/// tag name, `attrs` the attribute source (its leading whitespace included) and `self_slash` the "/" before ">".
#[derive(Clone, Copy, Debug)]
struct Markup {
    kind: Kind,
    ms: usize,
    me: usize,
    end_slash: bool,
    name: Span,
    attrs: Span,
    self_slash: bool,
}

/// The per-document search state of the markup scan.
struct Scanner<'a> {
    data: &'a str,
    gt: Finder,
    dq: Finder,
    sq: Finder,
    comment_end: Finder,
    cdata_end: Finder,
}

impl<'a> Scanner<'a> {
    fn new(data: &'a str) -> Scanner<'a> {
        Scanner { data, gt: Finder::new(">"), dq: Finder::new("\""), sq: Finder::new("'"), comment_end: Finder::new("-->"), cdata_end: Finder::new("]]>") }
    }
}

enum TagScan {
    Miss,
    Hit(Markup),
    Vm,
}

/// A quoted value opened in the attributes before `g` closes at the next quote of its kind. The match can then
/// go on past `g` only when a continuation accepts the char after that quote: whitespace, "/" or ">".
fn crosses(f: &mut Finder, data: &str, g: usize) -> bool {
    f.next(data, g + 1).and_then(|z| data[z + 1..].chars().next()).is_some_and(|c| is_ws(c) || c == '/' || c == '>')
}

/// The tag alternative of the markup pattern at `i`:
///   <(\/?)([a-zA-Z][TAG_NAME_CHARS]*)((?:\s+[^>]*?(?:'[^']*'|"[^"]*")?)*)\s*(\/?)>
/// When the text after the name is empty, "/" alone, or starts with whitespace, the only '>' the match can end at
/// is the first one after the name, unless a quote opened before it closes after it (crosses): that case is left
/// to the VM. Otherwise the captures are fixed: the attributes take everything before the end, and a "/" right
/// before the '>' is the self-closing slash (the attribute star takes all whitespace before it).
fn scan_tag(sc: &mut Scanner, i: usize) -> TagScan {
    let data = sc.data;
    let b = data.as_bytes();
    let mut j = i + 1;
    let end_slash = b.get(j) == Some(&b'/');
    if end_slash {
        j += 1;
    }
    if !b.get(j).is_some_and(|c| c.is_ascii_alphabetic()) {
        return TagScan::Miss;
    }
    let name_start = j;
    let full_end = tag_name_end(data, j + 1);
    let Some(g) = sc.gt.next(data, full_end) else { return TagScan::Miss };
    let mut end = full_end;
    loop {
        let seg = &data[end..g];
        let ws_led = seg.chars().next().is_some_and(is_ws);
        if seg.is_empty() || seg == "/" || ws_led {
            if ws_led && ((seg.contains('"') && crosses(&mut sc.dq, data, g)) || (seg.contains('\'') && crosses(&mut sc.sq, data, g))) {
                return TagScan::Vm;
            }
            let self_slash = seg.ends_with('/');
            let stop = if self_slash { g - 1 } else { g };
            return TagScan::Hit(Markup { kind: Kind::Tag, ms: i, me: g + 1, end_slash, name: (name_start, end), attrs: (end, stop), self_slash });
        }
        // The name is greedy but gives back: a whitespace char that is also a tag-name char (U+00A0, U+FEFF...) can
        // start the attributes instead. The last such char is the first split that works.
        match data[name_start + 1..end].char_indices().filter(|&(_, c)| is_ws(c)).last() {
            Some((p, _)) => end = name_start + 1 + p,
            None => return TagScan::Miss,
        }
    }
}

/// The markup match of a VM capture list (group 0 is the whole match).
fn tag_markup(caps: &[Option<Span>]) -> Markup {
    let (ms, me) = caps[0].unwrap();
    Markup {
        kind: Kind::Tag,
        ms,
        me,
        end_slash: caps[1].is_some_and(|(a, b)| b > a),
        name: caps[2].unwrap(),
        attrs: caps[3].unwrap_or((me, me)),
        self_slash: caps[4].is_some_and(|(a, b)| b > a),
    }
}

/// The next markup match at or after `from`: a comment or CDATA section, or a tag.
fn next_markup(sc: &mut Scanner, re: &Regex, from: usize, budget: &mut u64, scratch: &mut crate::regex::Scratch) -> Result<Option<Markup>, String> {
    let data = sc.data;
    let b = data.as_bytes();
    let mut i = from;
    while let Some(p) = find_byte(b'<', b, i) {
        i = p;
        if b.get(i + 1) == Some(&b'!') {
            if data[i..].starts_with("<!--") {
                if let Some(e) = sc.comment_end.next(data, i + 4) {
                    return Ok(Some(Markup { kind: Kind::Comment, ms: i, me: e + 3, end_slash: false, name: (0, 0), attrs: (0, 0), self_slash: false }));
                }
            } else if data[i..].starts_with("<![CDATA[") {
                if let Some(e) = sc.cdata_end.next(data, i + 9) {
                    return Ok(Some(Markup { kind: Kind::Cdata, ms: i, me: e + 3, end_slash: false, name: (0, 0), attrs: (0, 0), self_slash: false }));
                }
            }
        } else {
            match scan_tag(sc, i) {
                TagScan::Hit(m) => return Ok(Some(m)),
                TagScan::Miss => {}
                TagScan::Vm => match re.match_at(data, i, budget, scratch) {
                    Ok(Some(caps)) => return Ok(Some(tag_markup(&caps))),
                    Ok(None) => {}
                    Err(RegexError::Budget) => return Err(budget_msg()),
                },
            }
        }
        i += 1;
    }
    Ok(None)
}

/// The tag pattern as a regex (the VM's reference and fallback).
fn tag_regex() -> Regex {
    let ws = || class(vec![Item::Ws], false);
    let tag_chars = TAG_NAME_CHARS.iter().map(|(a, b)| Item::Range(char::from_u32(*a).unwrap(), char::from_u32(*b).unwrap())).collect();
    let name = group(seq(vec![class(vec![range('a', 'z'), range('A', 'Z')], false), star(class(tag_chars, false))]), 2);
    let quoted = alt(vec![
        seq(vec![ch('\''), star(class(vec![range('\'', '\'')], true)), ch('\'')]),
        seq(vec![ch('"'), star(class(vec![range('"', '"')], true)), ch('"')]),
    ]);
    let attr_piece = seq(vec![plus(ws()), lazy(class(vec![range('>', '>')], true)), opt(quoted)]);
    let attrs = group(star(attr_piece), 3);
    Regex::new(seq(vec![ch('<'), group(opt(ch('/')), 1), name, attrs, star(ws()), group(opt(ch('/')), 4), ch('>')]), 4)
}

// ---- unquoted values of closing tags, attributes ----

/// (?:^|\s)[^\s"'<>=\/]+\s*=\s*[^\s"'<>`]+$ : does the attribute source of a closing tag end in an unquoted
/// value? Decided in one pass. The value runs to the end without whitespace or quote-like chars, so only the
/// last such char matters; the key before an "=" is the maximal run of key chars, and it must start a word.
fn unquoted_value_at_end(s: &str) -> bool {
    let is_stop = |c: char| is_ws(c) || matches!(c, '"' | '\'' | '<' | '>' | '`');
    let is_key = |c: char| !is_ws(c) && !matches!(c, '"' | '\'' | '<' | '>' | '=' | '/');
    let last_stop = s.char_indices().filter(|&(_, c)| is_stop(c)).map(|(i, _)| i).last();
    let b = s.as_bytes();
    let mut e = 0;
    while let Some(p) = find_byte(b'=', b, e) {
        e = p + 1;
        let v = run_while(s, p + 1, is_ws);
        if v >= s.len() || last_stop.is_some_and(|l| l >= v) {
            continue;
        }
        let k_end = run_back(s, p, is_ws);
        let k_start = run_back(s, k_end, is_key);
        if k_start == k_end || (k_start > 0 && !s[..k_start].chars().next_back().is_some_and(is_ws)) {
            continue;
        }
        return true;
    }
    false
}

/// The position after the run of chars that satisfy `ok`, from byte `i`.
fn run_while(s: &str, mut i: usize, ok: impl Fn(char) -> bool) -> usize {
    while let Some(c) = s[i..].chars().next() {
        if !ok(c) {
            break;
        }
        i += c.len_utf8();
    }
    i
}

/// The position before the run of chars that satisfy `ok`, ending at byte `i`.
fn run_back(s: &str, mut i: usize, ok: impl Fn(char) -> bool) -> usize {
    while let Some(c) = s[..i].chars().next_back() {
        if !ok(c) {
            break;
        }
        i -= c.len_utf8();
    }
    i
}

/// One match of the attribute pattern at or after byte `from`: (end, key span, value span). Hand-written
/// because the pattern never needs to backtrack: the key and an unquoted value stop at characters the next part
/// cannot start with, and a quote that never closes is an unquoted value.
fn next_attr(c: &str, from: usize) -> Option<(usize, Span, Option<Span>)> {
    let b = c.as_bytes();
    let first = |x: u8| x.is_ascii_alphabetic() || b"_()[]#@$.?:".contains(&x);
    let rest = |x: u8| x.is_ascii_alphanumeric() || b"-._:()[]#".contains(&x);
    let start = (from..b.len()).find(|&i| first(b[i]))?;
    let mut end = start + 1;
    while end < b.len() && rest(b[end]) {
        end += 1;
    }
    let eq = run_while(c, end, is_ws);
    if b.get(eq) != Some(&b'=') {
        return Some((end, (start, end), None));
    }
    let v = run_while(c, eq + 1, is_ws);
    let quoted = match b.get(v) {
        Some(&q) if q == b'"' || q == b'\'' => b[v + 1..].iter().position(|&x| x == q).map(|n| v + n + 2),
        _ => None,
    };
    let vend = quoted.unwrap_or_else(|| run_while(c, v, |ch| !is_ws(ch)));
    if vend == v {
        return Some((end, (start, end), None));
    }
    Some((vend, (start, end), Some((v, vend))))
}

/// The value of an attribute span as node-html-parser reads it: quotes stripped; a lone quote is empty.
fn attr_value(c: &str, (a, b): Span) -> &str {
    if c.as_bytes()[a] == b'"' || c.as_bytes()[a] == b'\'' {
        if b - a <= 1 {
            return "";
        }
        let last = c[..b].char_indices().next_back().map_or(b, |(i, _)| i);
        return &c[a + 1..last];
    }
    &c[a..b]
}

/// Splits rawAttrs into (key, value) the way node-html-parser's `rawAttributes` getter does:
/// the first non-empty value wins; `__proto__` is skipped.
fn raw_attributes(raw: &str) -> Vec<(&str, Option<&str>)> {
    let mut out: Vec<(&str, Option<&str>)> = vec![];
    let mut index: HashMap<&str, usize> = HashMap::new();
    let mut from = 0usize;
    while let Some((end, (ks, ke), value)) = next_attr(raw, from) {
        from = end;
        let key = &raw[ks..ke];
        let val = value.map(|v| attr_value(raw, v));
        if key == "__proto__" {
            continue;
        }
        // few attributes: a scan beats hashing; a hostile tag with thousands gets the map
        let seen = if out.len() < 16 {
            out.iter().position(|(k, _)| *k == key)
        } else {
            if index.is_empty() {
                index.extend(out.iter().enumerate().map(|(i, (k, _))| (*k, i)));
            }
            index.get(key).copied()
        };
        match seen {
            Some(i) => {
                if out[i].1.unwrap_or("").is_empty() {
                    out[i].1 = val;
                }
            }
            None => {
                if !index.is_empty() {
                    index.insert(key, out.len());
                }
                out.push((key, val));
            }
        }
    }
    out
}

/// UTF-16 index of byte positions in the source: compile.js counts UTF-16 units. Queries never decrease.
struct Utf16At<'a> {
    src: &'a [u8],
    ascii: bool,
    byte: usize,
    unit: usize,
}

impl<'a> Utf16At<'a> {
    fn new(src: &'a str) -> Utf16At<'a> {
        Utf16At { src: src.as_bytes(), ascii: src.is_ascii(), byte: 0, unit: 0 }
    }

    fn at(&mut self, byte: usize) -> usize {
        if self.ascii {
            return byte;
        }
        while self.byte < byte {
            let c = self.src[self.byte];
            if c & 0xC0 != 0x80 {
                self.unit += if c >= 0xF0 { 2 } else { 1 };
            }
            self.byte += 1;
        }
        self.unit
    }
}

fn add_child(nodes: &mut Vec<Node>, parent: usize, node: Node) -> usize {
    nodes.push(node);
    let id = nodes.len() - 1;
    nodes[id].parent = parent;
    nodes[parent].kids.push(id);
    id
}

fn detach(nodes: &mut [Node], parent: usize, child: usize) {
    let kids = &mut nodes[parent].kids;
    if kids.last() == Some(&child) {
        kids.pop();
    } else {
        kids.retain(|&k| k != child);
    }
}

/// reparentChildren(source, parent): the children move, in order, to the end of parent.
fn reparent(nodes: &mut [Node], source: usize, parent: usize) {
    let kids = std::mem::take(&mut nodes[source].kids);
    for k in kids {
        nodes[k].parent = NONE;
        if parent != NONE {
            nodes[k].parent = parent;
            nodes[parent].kids.push(k);
        }
    }
}

/// base_parse + parse$1. `max_depth` bounds element nesting.
pub fn parse(src: &str, max_depth: usize, budget: &mut u64) -> Result<Doc, String> {
    static TAG_RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let re = TAG_RE.get_or_init(tag_regex);
    let mut data = String::with_capacity(OPEN.len() + src.len() + CLOSE.len());
    data.push_str(OPEN);
    data.push_str(src);
    data.push_str(CLOSE);
    let n = data.len();
    let data_end = n - CLOSE.len();
    let frame = OPEN.len();
    let mut units = Utf16At::new(src);
    let mut sc = Scanner::new(&data);
    let mut names = Names::new();
    let mut scratch = crate::regex::Scratch::default();

    let mut nodes = vec![Node::root()];
    let mut stack: Vec<usize> = vec![ROOT];
    // where the text after the last markup starts (None before the first one)
    let mut last_text: Option<usize> = None;
    let mut last_index = 0usize;

    loop {
        if last_index > n {
            break;
        }
        let Some(m) = next_markup(&mut sc, re, last_index, budget, &mut scratch)? else { break };
        let (ms, me) = (m.ms, m.me);
        last_index = me;
        let tag_name = &data[m.name.0..m.name.1];
        let tid = names.id(tag_name);
        let mut self_close = m.self_slash;
        let mut leading = m.end_slash;
        // the closing-tag quirk: an unquoted value at the end of a closing tag's attributes gets the "/" back
        let mut push_slash = false;
        if self_close && !leading && m.attrs.0 < m.attrs.1 && unquoted_value_at_end(&data[m.attrs.0..m.attrs.1]) && !names.infos[tid].void {
            push_slash = true;
            self_close = false;
        }

        let cur = *stack.last().unwrap();
        if let Some(lt) = last_text {
            if lt < ms {
                add_child(&mut nodes, cur, Node::text((lt, ms)));
            }
        }
        last_text = Some(me);

        if m.kind == Kind::Cdata {
            add_child(&mut nodes, cur, Node::text((ms, me)));
            continue;
        }
        if m.kind == Kind::Comment {
            continue; // comments are dropped (comment: false)
        }
        if tag_name == FRAMEFLAG {
            continue;
        }

        if !leading {
            while let Some(&top) = stack.last() {
                if top == ROOT {
                    break;
                }
                let closes = names.infos[nodes[top].id].opens.is_some_and(|l| l.contains(&tag_name));
                if self_close || !closes {
                    break;
                }
                stack.pop();
            }
            let parent = *stack.last().unwrap();
            if stack.len() > max_depth {
                return Err(format!("elements are nested more than {} levels deep", max_depth));
            }
            let raw_attrs = if m.attrs.0 < m.attrs.1 {
                let first = data[m.attrs.0..].chars().next().map_or(0, |c| c.len_utf8());
                (m.attrs.0 + first, m.attrs.1 + push_slash as usize)
            } else {
                (0, 0)
            };
            let el = add_child(&mut nodes, parent, Node::element(m.name, tid, raw_attrs, units.at(ms - frame) as i64));
            stack.push(el);
            if names.infos[tid].block_text {
                let close_markup = format!("</{}>", tag_name);
                let close_index = find_str(&data, &close_markup, last_index);
                // the text runs from the tag's end to the search's end; JS substring() swaps the ends when the
                // search ends first (the frame's closing tag, swallowed by an unclosed element's start tag)
                let text_end = close_index.unwrap_or(data_end);
                let (lo, hi) = if text_end < me { (text_end, me) } else { (me, text_end) };
                let t = &data[lo..hi];
                if !t.is_empty() && !js_ws_only(t) {
                    add_child(&mut nodes, el, Node::text((lo, hi)));
                }
                match close_index {
                    None => {
                        last_text = Some(n + 1);
                        last_index = n + 1;
                    }
                    Some(ci) => {
                        let end = ci + close_markup.len();
                        last_text = Some(end);
                        last_index = end;
                        leading = true;
                    }
                }
            }
        }

        if leading || self_close || names.infos[tid].void {
            loop {
                let cur = *stack.last().unwrap();
                if cur != ROOT && nodes[cur].id == tid {
                    stack.pop();
                    break;
                }
                if cur != ROOT && names.infos[nodes[cur].id].closes.is_some_and(|l| l.contains(&tag_name)) {
                    stack.pop();
                    continue;
                }
                if cur != ROOT {
                    if let Some(except) = names.infos[nodes[cur].id].except {
                        if stack.len() > 1 {
                            let pc = stack[stack.len() - 2];
                            let closing_tag = tag_name.to_lowercase();
                            if pc != ROOT && same_lower(tag_of(&data, &nodes[pc]), &closing_tag) && !except.contains(&closing_tag.as_str()) {
                                stack.pop();
                                continue;
                            }
                        }
                    }
                }
                break;
            }
        }
    }

    drop(names);
    drop(sc);
    // parse$1: elements still open at the end are dissolved into their parent (or, when they repeat
    // the parent's tag, into the grandparent)
    while stack.len() > 1 {
        let last = stack.pop().unwrap();
        let one_before = *stack.last().unwrap();
        let parent = nodes[last].parent;
        if parent != NONE && nodes[parent].parent != NONE {
            if parent == one_before && same_upper(tag_of(&data, &nodes[last]), tag_of(&data, &nodes[one_before])) {
                detach(&mut nodes, one_before, last);
                let grand = nodes[one_before].parent;
                reparent(&mut nodes, last, grand);
                stack.pop();
            } else {
                detach(&mut nodes, one_before, last);
                reparent(&mut nodes, last, one_before);
            }
        }
    }
    // the budget bounds the attribute work of hostile tags (charged here, decoded on first use)
    for node in &nodes {
        if node.element && node.raw_attrs.0 < node.raw_attrs.1 {
            charge(budget, data[node.raw_attrs.0..node.raw_attrs.1].chars().count())?;
        }
    }
    Ok(Doc { data, nodes })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The markup pattern's comment and CDATA alternatives, for the VM reference.
    fn comment_regex(cdata: bool) -> Regex {
        use crate::regex::{lazy as lz, Node as RNode};
        let any = || class(vec![Item::Ws, Item::NonWs], false);
        let text = |s: &str| RNode::Seq(s.chars().map(RNode::Char).collect());
        let arm = if cdata { seq(vec![text("<![CDATA["), lz(any()), text("]]>")]) } else { seq(vec![text("<!--"), lz(any()), text("-->")]) };
        Regex::new(arm, 0)
    }

    /// The reference scan: the VM at every '<' (no fast paths), the same arms in the same order.
    fn reference_markup(data: &str, from: usize, budget: &mut u64) -> Vec<Markup> {
        let (comment, cdata, tag) = (comment_regex(false), comment_regex(true), tag_regex());
        let mut scratch = crate::regex::Scratch::default();
        let mut out = vec![];
        let mut i = from;
        while let Some(p) = find_byte(b'<', data.as_bytes(), i) {
            i = p;
            let mut hit = None;
            for (re, kind) in [(&comment, Kind::Comment), (&cdata, Kind::Cdata), (&tag, Kind::Tag)] {
                if let Some(caps) = re.match_at(data, i, budget, &mut scratch).unwrap() {
                    let (ms, me) = caps[0].unwrap();
                    hit = Some(if kind == Kind::Tag {
                        tag_markup(&caps)
                    } else {
                        Markup { kind, ms, me, end_slash: false, name: (0, 0), attrs: (0, 0), self_slash: false }
                    });
                    break;
                }
            }
            if let Some(m) = hit {
                out.push(m);
                i = m.me;
            } else {
                i += 1;
            }
        }
        out
    }

    /// The scanner's sequence of markup matches (the same loop parse runs).
    fn scanned_markup(data: &str, budget: &mut u64) -> Vec<Markup> {
        let re = tag_regex();
        let mut sc = Scanner::new(data);
        let mut scratch = crate::regex::Scratch::default();
        let mut out = vec![];
        let mut from = 0;
        while let Some(m) = next_markup(&mut sc, &re, from, budget, &mut scratch).unwrap() {
            out.push(m);
            from = m.me;
        }
        out
    }

    fn key(m: &Markup) -> (usize, usize, Kind, bool, Span, Span, bool) {
        (m.ms, m.me, m.kind, m.end_slash, m.name, m.attrs, m.self_slash)
    }

    /// A tiny xorshift generator for the random cases
    fn rng(seed: &mut u32) -> u32 {
        *seed ^= *seed << 13;
        *seed ^= *seed >> 17;
        *seed ^= *seed << 5;
        *seed
    }

    /// Every short tag candidate, decided by scan_tag, agrees with the VM wherever scan_tag decides.
    #[test]
    fn scan_tag_agrees_with_the_vm() {
        let re = tag_regex();
        let alphabet: Vec<char> = "<a/ \"'>=é\u{a0}\u{feff}".chars().collect();
        let mut decided = 0usize;
        let mut vm_cases = 0usize;
        let mut scratch = crate::regex::Scratch::default();
        // every string of up to six chars
        let mut strings: Vec<String> = vec![String::new()];
        let mut level = vec![String::new()];
        for _ in 0..6 {
            level = level.iter().flat_map(|s| alphabet.iter().map(move |c| format!("{}{}", s, c))).collect();
            strings.extend(level.iter().cloned());
        }
        for s in &strings {
            let data = format!("<{}", s);
            let mut sc = Scanner::new(&data);
            let mut budget = 1_000_000u64;
            let vm = re.match_at(&data, 0, &mut budget, &mut scratch).unwrap();
            match scan_tag(&mut sc, 0) {
                TagScan::Hit(m) => {
                    decided += 1;
                    let caps: Vec<Option<Span>> = vm.clone().unwrap_or_default();
                    assert!(!caps.is_empty(), "scan_tag matched {:?} where the VM does not", data);
                    let got = tag_markup(&caps);
                    assert_eq!(key(&got), key(&m), "{:?}", data);
                }
                TagScan::Miss => {
                    decided += 1;
                    assert!(vm.is_none(), "scan_tag misses {:?} where the VM matches", data);
                }
                TagScan::Vm => vm_cases += 1,
            }
        }
        assert!(decided > 100_000, "decided only {}", decided);
        assert!(vm_cases < decided / 4, "the VM is needed for {} of {} cases", vm_cases, decided);
    }

    /// The whole markup scan agrees with the VM reference on random tag soup, comments and CDATA included.
    #[test]
    fn markup_scan_agrees_with_the_vm() {
        let tokens = ["<", "<!--", "-->", "<![CDATA[", "]]>", "<a", "</a", "<b x=\"1\">", "</b>", " ", "x", "=", "\"", "'", ">", "/", "é", "\n", "<br/>", "<p class=\"a>", "<!", "--"];
        let mut seed = 0x2545_f491u32;
        for _ in 0..30_000 {
            let len = rng(&mut seed) as usize % 14;
            let data: String = (0..len).map(|_| tokens[rng(&mut seed) as usize % tokens.len()]).collect();
            let mut b1 = 1_000_000u64;
            let mut b2 = 1_000_000u64;
            let got: Vec<_> = scanned_markup(&data, &mut b1).iter().map(key).collect();
            let want: Vec<_> = reference_markup(&data, 0, &mut b2).iter().map(key).collect();
            assert_eq!(got, want, "{:?}", data);
        }
    }

    /// next_attr must find exactly what the pattern it replaces finds.
    #[test]
    fn next_attr_agrees_with_the_vm() {
        let re = {
            let first: Vec<Item> = "_()[]#@$.?:".chars().map(|c| Item::Range(c, c)).chain([range('a', 'z'), range('A', 'Z')]).collect();
            let rest: Vec<Item> = "-._:()[]#".chars().map(|c| Item::Range(c, c)).chain([range('a', 'z'), range('A', 'Z'), range('0', '9')]).collect();
            let key = group(seq(vec![class(first, false), star(class(rest, false))]), 1);
            let ws = || class(vec![Item::Ws], false);
            let value = group(
                alt(vec![
                    seq(vec![ch('\''), star(class(vec![range('\'', '\'')], true)), ch('\'')]),
                    seq(vec![ch('"'), star(class(vec![range('"', '"')], true)), ch('"')]),
                    plus(class(vec![Item::NonWs], false)),
                ]),
                2,
            );
            Regex::new(seq(vec![key, opt(seq(vec![star(ws()), ch('='), star(ws()), value]))]), 2)
        };
        let alphabet: Vec<char> = "ab-_:=='\"  \n/<@1é\u{a0}".chars().collect();
        let mut seed = 0x2545_f491u32;
        for _ in 0..200_000 {
            let data: String = (0..12).map(|_| alphabet[rng(&mut seed) as usize % alphabet.len()]).collect();
            let vm = re.search(&data, 0, &mut 1_000_000).unwrap().map(|m| (m[0].unwrap().1, m[1].unwrap(), m[2]));
            assert_eq!(next_attr(&data, 0), vm, "{:?}", data);
        }
    }

    /// unquoted_value_at_end must agree with the pattern it replaces.
    #[test]
    fn unquoted_value_agrees_with_the_vm() {
        use crate::regex::Node as RNode;
        let re = {
            let left = class(vec![Item::Ws, Item::Range('"', '"'), Item::Range('\'', '\''), Item::Range('<', '<'), Item::Range('>', '>'), Item::Range('=', '='), Item::Range('/', '/')], true);
            let right = class(vec![Item::Ws, Item::Range('"', '"'), Item::Range('\'', '\''), Item::Range('<', '<'), Item::Range('>', '>'), Item::Range('`', '`')], true);
            let ws = || class(vec![Item::Ws], false);
            Regex::new(seq(vec![alt(vec![RNode::Start, ws()]), plus(left), star(ws()), ch('='), star(ws()), plus(right), RNode::End]), 0)
        };
        let alphabet: Vec<char> = "a =\"'<>`/\t\u{a0}é-".chars().collect();
        let mut seed = 0x9e37_79b9u32;
        for _ in 0..200_000 {
            let len = rng(&mut seed) as usize % 11;
            let data: String = (0..len).map(|_| alphabet[rng(&mut seed) as usize % alphabet.len()]).collect();
            let vm = re.search(&data, 0, &mut 1_000_000).unwrap().is_some();
            assert_eq!(unquoted_value_at_end(&data), vm, "{:?}", data);
        }
    }

    #[test]
    fn utf16_index_counts_surrogate_pairs() {
        let src = "a😀é\n<b>";
        let mut u = Utf16At::new(src);
        let at = src.find('<').unwrap();
        assert_eq!(u.at(at), src.encode_utf16().count() - 3);
    }

    #[test]
    fn finder_agrees_with_a_fresh_search() {
        let hay = "ab>cd>>e>f";
        let mut f = Finder::new(">");
        for from in [0usize, 3, 2, 5, 9, 4, 10, 0, 7] {
            assert_eq!(f.next(hay, from), find_str(hay, ">", from), "from {}", from);
        }
    }
}
