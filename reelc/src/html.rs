//! HTML tree builder: a port of the node-html-parser 9 parser Reel's compile.js uses
//! (PARSE = { comment: false, blockTextElements: script, style, pre, textarea }), including its
//! tag-closing tables, raw-text elements, unclosed-tag repair and attribute quirks.
use crate::entities::{self, Mode};
use crate::gen::{CLOSED_BY_CLOSE, CLOSED_BY_CLOSE_EXCEPT, CLOSED_BY_OPEN, TAG_NAME_CHARS};
use crate::regex::{alt, class, ch, group, lazy, opt, plus, range, seq, star, text, Item, Node, Regex, RegexError};

pub const ROOT: usize = 0;
const NONE: usize = usize::MAX;
const FRAMEFLAG: &str = "documentfragmentcontainer";
/// node-html-parser's VoidTag list (note: no lookup is case-insensitive; see is_void)
const VOID_LIST: &[&str] = &["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"];

pub struct Node_ {
    pub element: bool,
    /// decoded attributes of an element (computed once, after the tree is built)
    pub attrs: std::rc::Rc<Vec<(String, String)>>,
    /// rawTagName ("" for text and the root)
    pub tag: String,
    /// rawAttrs, the attribute source after the tag name
    pub raw_attrs: String,
    /// raw text for text nodes
    pub raw: String,
    pub kids: Vec<usize>,
    pub parent: usize,
    /// range[0]: char index of the tag in the source (-1 when unknown)
    pub start: i64,
}

pub struct Doc {
    pub nodes: Vec<Node_>,
}

/// rawTagName-based node-html-parser tests.
pub fn is_void(name: &str) -> bool {
    // the list is ASCII, so comparing with ASCII upper-casing is the same as toUpperCase
    VOID_LIST.iter().any(|v| *v == name || (v.len() == name.len() && v.bytes().zip(name.bytes()).all(|(a, b)| a.to_ascii_uppercase() == b)))
}
fn is_block_text(name: &str) -> bool {
    ["script", "style", "pre", "textarea"].iter().any(|v| v.eq_ignore_ascii_case(name))
}
fn is_raw_text_el(name: &str) -> bool {
    name.eq_ignore_ascii_case("script") || name.eq_ignore_ascii_case("style")
}

fn js_ws_only(s: &str) -> bool {
    s.chars().all(crate::regex::is_ws)
}

/// The closing table as a map (built once): key -> the tags it closes
type Table = std::collections::BTreeMap<&'static str, &'static [&'static str]>;
fn table_map(src: &'static [(&'static str, &'static [&'static str])]) -> Table {
    src.iter().map(|(k, v)| (*k, *v)).collect()
}
fn opening_map() -> &'static Table {
    static M: std::sync::OnceLock<Table> = std::sync::OnceLock::new();
    M.get_or_init(|| table_map(CLOSED_BY_OPEN))
}
fn closing_map() -> &'static Table {
    static M: std::sync::OnceLock<Table> = std::sync::OnceLock::new();
    M.get_or_init(|| table_map(CLOSED_BY_CLOSE))
}
fn except_map() -> &'static Table {
    static M: std::sync::OnceLock<Table> = std::sync::OnceLock::new();
    M.get_or_init(|| table_map(CLOSED_BY_CLOSE_EXCEPT))
}
fn lookup(table: &'static Table, key: &str) -> Option<&'static [&'static str]> {
    table.get(key).copied()
}

fn lower(s: &str) -> String {
    s.to_lowercase()
}

// ---- the regexes ----

fn tag_name_class() -> Node {
    let items = TAG_NAME_CHARS
        .iter()
        .map(|(a, b)| Item::Range(char::from_u32(*a).unwrap(), char::from_u32(*b).unwrap()))
        .collect();
    class(items, false)
}

fn any_char() -> Node {
    class(vec![Item::Ws, Item::NonWs], false)
}

fn ws() -> Node {
    class(vec![Item::Ws], false)
}

/// <!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)([a-zA-Z][...]*)((?:\s+[^>]*?(?:(?:'[^']*')|(?:"[^"]*"))?)*)\s*(\/?)>
fn markup_regex(cdata: bool) -> Regex {
    let mut arms = vec![seq(vec![text("<!--"), lazy(any_char()), text("-->")])];
    if cdata {
        arms.push(seq(vec![text("<![CDATA["), lazy(any_char()), text("]]>")]));
    }
    let name = group(seq(vec![class(vec![range('a', 'z'), range('A', 'Z')], false), star(tag_name_class())]), 2);
    let quoted = alt(vec![
        seq(vec![ch('\''), star(class(vec![range('\'', '\'')], true)), ch('\'')]),
        seq(vec![ch('"'), star(class(vec![range('"', '"')], true)), ch('"')]),
    ]);
    let attr_piece = seq(vec![plus(ws()), lazy(class(vec![range('>', '>')], true)), opt(quoted)]);
    let attrs = group(star(attr_piece), 3);
    arms.push(seq(vec![ch('<'), group(opt(ch('/')), 1), name, attrs, star(ws()), group(opt(ch('/')), 4), ch('>')]));
    Regex::new(alt(arms), 4)
}

/// (?:^|\s)[^\s"'<>=\/]+\s*=\s*[^\s"'<>`]+$
fn unquoted_value_at_end() -> Regex {
    let left = class(vec![Item::Ws, Item::Range('"', '"'), Item::Range('\'', '\''), Item::Range('<', '<'), Item::Range('>', '>'), Item::Range('=', '='), Item::Range('/', '/')], true);
    let right = class(vec![Item::Ws, Item::Range('"', '"'), Item::Range('\'', '\''), Item::Range('<', '<'), Item::Range('>', '>'), Item::Range('`', '`')], true);
    Regex::new(
        seq(vec![alt(vec![Node::Start, ws()]), plus(left), star(ws()), ch('='), star(ws()), plus(right), Node::End]),
        0,
    )
}

/// ([_a-zA-Z()[\]#@$.?:][a-zA-Z0-9-._:()[\]#]*)(?:\s*=\s*((?:'[^']*')|(?:"[^"]*")|\S+))?
#[cfg(test)]
fn raw_attr_regex() -> Regex {
    let first: Vec<Item> = "_()[]#@$.?:".chars().map(|c| Item::Range(c, c)).chain([range('a', 'z'), range('A', 'Z')]).collect();
    let rest: Vec<Item> = "-._:()[]#".chars().map(|c| Item::Range(c, c)).chain([range('a', 'z'), range('A', 'Z'), range('0', '9')]).collect();
    let key = group(seq(vec![class(first, false), star(class(rest, false))]), 1);
    let value = group(
        alt(vec![
            seq(vec![ch('\''), star(class(vec![range('\'', '\'')], true)), ch('\'')]),
            seq(vec![ch('"'), star(class(vec![range('"', '"')], true)), ch('"')]),
            plus(class(vec![Item::NonWs], false)),
        ]),
        2,
    );
    Regex::new(seq(vec![key, opt(seq(vec![star(ws()), ch('='), star(ws()), value]))]), 2)
}

/// One match of raw_attr_regex at or after `from`: (end, key, value). The pattern never needs to backtrack: the key and an
/// unquoted value stop at characters the next part cannot start with, and a quote that never closes is an unquoted value.
fn next_attr(c: &[char], from: usize) -> Option<(usize, (usize, usize), Option<(usize, usize)>)> {
    let first = |c: char| c.is_ascii_alphabetic() || "_()[]#@$.?:".contains(c);
    let rest = |c: char| c.is_ascii_alphanumeric() || "-._:()[]#".contains(c);
    let run = |mut i: usize, ok: &dyn Fn(char) -> bool| {
        while i < c.len() && ok(c[i]) {
            i += 1;
        }
        i
    };
    let start = (from..c.len()).find(|&i| first(c[i]))?;
    let end = run(start + 1, &rest);
    let eq = run(end, &crate::regex::is_ws);
    if c.get(eq) != Some(&'=') {
        return Some((end, (start, end), None));
    }
    let v = run(eq + 1, &crate::regex::is_ws);
    let quoted = c.get(v).filter(|q| **q == '"' || **q == '\'').and_then(|q| c[v + 1..].iter().position(|x| x == q));
    let vend = match quoted {
        Some(n) => v + n + 2,
        None => run(v, &|x| !crate::regex::is_ws(x)),
    };
    if vend == v {
        return Some((end, (start, end), None));
    }
    Some((vend, (start, end), Some((v, vend))))
}

/// Splits rawAttrs into (key, value) the way node-html-parser's `rawAttributes` getter does:
/// the first non-empty value wins; quotes are stripped; `__proto__` is skipped.
pub fn raw_attributes(raw: &str, budget: &mut u64) -> Result<Vec<(String, Option<String>)>, String> {
    let chars: Vec<char> = raw.chars().collect();
    charge(budget, chars.len())?;
    let mut out: Vec<(String, Option<String>)> = vec![];
    let mut index: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut from = 0usize;
    while let Some((end, (ks, ke), value)) = next_attr(&chars, from) {
        from = end;
        let key: String = chars[ks..ke].iter().collect();
        let val: Option<String> = value.map(|(a, b)| match chars[a] {
            '"' | '\'' if b - a <= 1 => String::new(),
            '"' | '\'' => chars[a + 1..b - 1].iter().collect(),
            _ => chars[a..b].iter().collect(),
        });
        if key == "__proto__" {
            continue;
        }
        // few attributes: a scan beats hashing; a hostile tag with thousands gets the map
        let seen = if out.len() < 16 { out.iter().position(|(k, _)| *k == key) } else {
            if index.is_empty() {
                index.extend(out.iter().enumerate().map(|(i, (k, _))| (k.clone(), i)));
            }
            index.get(&key).copied()
        };
        match seen {
            Some(i) => {
                if out[i].1.as_deref().unwrap_or("").is_empty() {
                    out[i].1 = val;
                }
            }
            None => {
                if !index.is_empty() {
                    index.insert(key.clone(), out.len());
                }
                out.push((key, val));
            }
        }
    }
    Ok(out)
}

fn budget_msg() -> String {
    "markup is too complex to parse (regex step limit)".to_string()
}

/// JS object key order: array-index keys ascending first, then the rest in insertion order.
pub fn js_key_order<T: Clone>(entries: &[(String, T)]) -> Vec<(String, T)> {
    let is_index = |k: &str| k.len() > 0 && k.bytes().all(|b| b.is_ascii_digit()) && (k == "0" || !k.starts_with('0')) && k.parse::<u64>().map(|n| n < 4294967295).unwrap_or(false);
    let mut idx: Vec<(u64, (String, T))> = entries.iter().filter(|(k, _)| is_index(k)).map(|(k, v)| (k.parse().unwrap(), (k.clone(), v.clone()))).collect();
    idx.sort_by_key(|(n, _)| *n);
    let mut out: Vec<(String, T)> = idx.into_iter().map(|(_, e)| e).collect();
    out.extend(entries.iter().filter(|(k, _)| !is_index(k)).cloned());
    out
}

impl Doc {
    /// The element's attributes: decoded values, in JS object order.
    pub fn attributes(&self, idx: usize) -> std::rc::Rc<Vec<(String, String)>> {
        self.nodes[idx].attrs.clone()
    }

    pub fn tag(&self, idx: usize) -> &str {
        &self.nodes[idx].tag
    }

    /// raw text of a text node
    pub fn raw(&self, idx: usize) -> &str {
        &self.nodes[idx].raw
    }

    pub fn kids(&self, idx: usize) -> &[usize] {
        &self.nodes[idx].kids
    }

    /// char index of the tag in the source (-1 when unknown)
    pub fn start(&self, idx: usize) -> i64 {
        self.nodes[idx].start
    }

    pub fn is_elem(&self, idx: usize) -> bool {
        self.nodes[idx].element
    }

    /// node.rawTagName === name (text nodes have "")
    pub fn is_named(&self, idx: usize, name: &str) -> bool {
        self.nodes[idx].element && self.nodes[idx].tag == name
    }

    /// Descendants (document order) whose lowercased tag name equals `name` (css-select tag selector).
    pub fn query_all(&self, idx: usize, name: &str) -> Vec<usize> {
        let mut out = vec![];
        let mut stack: Vec<usize> = self.nodes[idx].kids.iter().rev().copied().collect();
        while let Some(n) = stack.pop() {
            if self.nodes[n].element {
                if lower(&self.nodes[n].tag) == name {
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
            return n.raw.clone();
        }
        if n.tag.eq_ignore_ascii_case("br") {
            return "\n".into();
        }
        n.kids.iter().map(|&k| self.raw_text(k)).collect()
    }

    /// node.text (textOf): entities decoded, <br> is "\n", raw text elements are not decoded.
    pub fn text(&self, idx: usize) -> String {
        let n = &self.nodes[idx];
        if n.element {
            if is_raw_text_el(&n.tag) {
                return self.raw_text(idx);
            }
            if n.tag.eq_ignore_ascii_case("br") {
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
                raw.push_str(&self.nodes[k].raw);
            }
        }
        text.push_str(&entities::decode(&raw, Mode::Legacy));
        text
    }

    /// toString() of an element as node-html-parser serialises it (used for raw-text elements).
    pub fn to_source(&self, idx: usize) -> String {
        let n = &self.nodes[idx];
        if !n.element {
            return n.raw.clone();
        }
        let attrs = if n.raw_attrs.is_empty() { String::new() } else { format!(" {}", n.raw_attrs) };
        if is_void(&lower(&n.tag)) {
            return format!("<{}{}>", n.tag, attrs);
        }
        let inner: String = n.kids.iter().map(|&k| self.to_source(k)).collect();
        format!("<{}{}>{}</{}>", n.tag, attrs, inner, n.tag)
    }
}

/// The tag alternative of the markup pattern at `i`, decided without the VM for the common shape: a name,
/// then a segment that starts with whitespace (or is empty), has no "/" and whose quotes close inside it.
/// For that shape the pattern's only possible match ends at the first ">". Some(None): no match at i;
/// None: the VM must decide.
fn fast_tag(data: &[char], i: usize, budget: &mut u64) -> Result<Option<Option<Vec<Option<(usize, usize)>>>>, String> {
    let n = data.len();
    let mut j = i + 1;
    let slash = data.get(j) == Some(&'/');
    if slash {
        j += 1;
    }
    if !data.get(j).map_or(false, |c| c.is_ascii_alphabetic()) {
        return Ok(Some(None));
    }
    let name_start = j;
    j += 1;
    while j < n && is_tag_name_char(data[j]) {
        j += 1;
    }
    let name_end = j;
    // the scan to the next ">" is charged to the budget like the VM's steps
    let g = match data[j..].iter().position(|&c| c == '>') {
        Some(p) => j + p,
        None => return charge(budget, n - i).map(|_| Some(None)),
    };
    charge(budget, g - i)?;
    let seg = &data[name_end..g];
    if !seg.is_empty() && !crate::regex::is_ws(seg[0]) {
        return Ok(None);
    }
    if seg.contains(&'/') {
        return Ok(None);
    }
    let mut k = 0;
    while k < seg.len() {
        let c = seg[k];
        if c == '"' || c == '\'' {
            match seg[k + 1..].iter().position(|&x| x == c) {
                Some(p) => k += p + 2,
                None => return Ok(None),
            }
        } else {
            k += 1;
        }
    }
    let lead = if slash { (i + 1, i + 2) } else { (i + 1, i + 1) };
    Ok(Some(Some(vec![Some((i, g + 1)), Some(lead), Some((name_start, name_end)), Some((name_end, g)), Some((g, g))])))
}

fn charge(budget: &mut u64, steps: usize) -> Result<(), String> {
    if (steps as u64) > *budget {
        return Err(budget_msg());
    }
    *budget -= steps as u64;
    Ok(())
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

/// The next match of the markup pattern at or after `from`: a tag is decided by fast_tag when it can be,
/// otherwise by the VM at that position (comments and CDATA always go to the VM).
fn next_markup(re: &Regex, data: &[char], from: usize, budget: &mut u64, scratch: &mut crate::regex::Scratch) -> Result<Option<Vec<Option<(usize, usize)>>>, String> {
    for i in from..data.len() {
        if data[i] != '<' {
            continue;
        }
        if data.get(i + 1) != Some(&'!') {
            if let Some(found) = fast_tag(data, i, budget)? {
                if let Some(caps) = found {
                    return Ok(Some(caps));
                }
                continue;
            }
        }
        match re.match_at(data, i, budget, scratch) {
            Ok(Some(caps)) => return Ok(Some(caps)),
            Ok(None) => {}
            Err(RegexError::Budget) => return Err(budget_msg()),
        }
    }
    Ok(None)
}

fn find_from(hay: &[char], needle: &[char], from: usize) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    (from..=hay.len() - needle.len()).find(|&i| hay[i..i + needle.len()] == *needle)
}

/// base_parse + parse$1. `max_depth` bounds element nesting.
pub fn parse(src: &str, max_depth: usize, budget: &mut u64) -> Result<Doc, String> {
    static MARKUP: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    static MARKUP_CDATA: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    static UNQUOTED: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let has_cdata = src.contains("<![CDATA[");
    let re = if has_cdata { MARKUP_CDATA.get_or_init(|| markup_regex(true)) } else { MARKUP.get_or_init(|| markup_regex(false)) };
    let unquoted = UNQUOTED.get_or_init(unquoted_value_at_end);
    let open = "<documentfragmentcontainer>".chars();
    let close = "</documentfragmentcontainer>".chars();
    let data: Vec<char> = open.clone().chain(src.chars()).chain(close).collect();
    let n = data.len();
    let frame_offset = open.clone().count() as i64;
    let data_end = n - 28;

    let mut scratch = crate::regex::Scratch::default();
    let mut nodes = vec![Node_ { element: false, attrs: Default::default(), tag: String::new(), raw_attrs: String::new(), raw: String::new(), kids: vec![], parent: NONE, start: 0 }];
    let mut stack: Vec<usize> = vec![ROOT];
    let mut last_text: i64 = -1;
    let mut last_index: usize = 0;

    let add_child = |nodes: &mut Vec<Node_>, parent: usize, child: Node_| -> usize {
        nodes.push(child);
        let id = nodes.len() - 1;
        nodes[id].parent = parent;
        nodes[parent].kids.push(id);
        id
    };
    let text_node = |raw: String| Node_ { element: false, attrs: Default::default(), tag: String::new(), raw_attrs: String::new(), raw, kids: vec![], parent: NONE, start: -1 };

    loop {
        if last_index > n {
            break;
        }
        let m = match next_markup(&re, &data, last_index, budget, &mut scratch)? {
            Some(m) => m,
            None => break,
        };
        let (ms, me) = m[0].unwrap();
        let slice = |g: usize| m[g].map(|(a, b)| data[a..b].iter().collect::<String>());
        let match_len = me - ms;
        let tag_start = ms;
        let tag_end = me;
        last_index = me;
        let mut leading = slice(1).map(|s| !s.is_empty()).unwrap_or(false);
        let tag_name = slice(2).unwrap_or_default();
        let mut attributes = slice(3).unwrap_or_default();
        let mut closing = slice(4).map(|s| !s.is_empty()).unwrap_or(false);

        if closing && !leading && unquoted_matches(&unquoted, &attributes, budget)? && !is_void(&tag_name) {
            attributes.push('/');
            closing = false;
        }

        let cur = *stack.last().unwrap();
        if last_text > -1 && (last_text as usize) + match_len < tag_end {
            let t: String = data[last_text as usize..tag_start].iter().collect();
            add_child(&mut nodes, cur, text_node(t));
        }
        last_text = last_index as i64;

        if has_cdata && data[ms..].starts_with(&['<', '!', '[', 'C', 'D', 'A', 'T', 'A', '[']) {
            add_child(&mut nodes, cur, text_node(data[ms..me].iter().collect()));
            continue;
        }
        if tag_name == FRAMEFLAG {
            continue;
        }
        if data.get(ms + 1) == Some(&'!') {
            continue; // comments are dropped (comment: false)
        }

        if !leading {
            while let Some(&top) = stack.last() {
                if top == ROOT {
                    break;
                }
                let closes = lookup(opening_map(), &nodes[top].tag).map(|l| l.contains(&tag_name.as_str())).unwrap_or(false);
                if !(!closing && closes) {
                    break;
                }
                stack.pop();
            }
            let parent = *stack.last().unwrap();
            if stack.len() > max_depth {
                return Err(format!("elements are nested more than {} levels deep", max_depth));
            }
            let el = add_child(
                &mut nodes,
                parent,
                Node_ { element: true, attrs: Default::default(), tag: tag_name.clone(), raw_attrs: attributes.chars().skip(1).collect(), raw: String::new(), kids: vec![], parent: NONE, start: tag_start as i64 - frame_offset },
            );
            stack.push(el);
            if is_block_text(&tag_name) {
                let close_markup: Vec<char> = format!("</{}>", tag_name).chars().collect();
                let close_index = find_from(&data, &close_markup, last_index);
                let text_end = close_index.unwrap_or(data_end);
                if text_end > tag_end {
                    let t: String = data[tag_end..text_end].iter().collect();
                    if !t.is_empty() && !js_ws_only(&t) {
                        add_child(&mut nodes, el, text_node(t));
                    }
                }
                match close_index {
                    None => {
                        last_text = n as i64 + 1;
                        last_index = n + 1;
                    }
                    Some(ci) => {
                        last_text = (ci + close_markup.len()) as i64;
                        last_index = ci + close_markup.len();
                        leading = true;
                    }
                }
            }
        }

        if leading || closing || is_void(&tag_name) {
            loop {
                let cur = *stack.last().unwrap();
                if cur != ROOT && nodes[cur].tag == tag_name {
                    stack.pop();
                    break;
                }
                let upper = nodes[cur].tag.to_uppercase();
                if cur != ROOT && lookup(closing_map(), &upper).map(|l| l.contains(&tag_name.as_str())).unwrap_or(false) {
                    stack.pop();
                    continue;
                }
                let open_tag = lower(&nodes[cur].tag);
                if cur != ROOT {
                    if let Some(except) = lookup(except_map(), &open_tag) {
                        let closing_tag = lower(&tag_name);
                        if stack.len() > 1 {
                            let pc = stack[stack.len() - 2];
                            if pc != ROOT && lower(&nodes[pc].tag) == closing_tag && !except.contains(&closing_tag.as_str()) {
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

    // parse$1: elements still open at the end are dissolved into their parent (or, when they repeat
    // the parent's tag, into the grandparent)
    while stack.len() > 1 {
        let last = stack.pop().unwrap();
        let one_before = *stack.last().unwrap();
        let parent = nodes[last].parent;
        if parent != NONE && nodes[parent].parent != NONE {
            if parent == one_before && nodes[last].tag.to_uppercase() == nodes[one_before].tag.to_uppercase() {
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
    // attributes, decoded once per element; the budget bounds the pattern work for hostile tags
    for i in 0..nodes.len() {
        if nodes[i].element && !nodes[i].raw_attrs.is_empty() {
            let raw = raw_attributes(&nodes[i].raw_attrs, budget)?;
            let ordered = js_key_order(&raw);
            nodes[i].attrs = std::rc::Rc::new(ordered.into_iter().map(|(k, v)| (k, entities::decode(&v.unwrap_or_default(), Mode::Attribute))).collect());
        }
    }
    Ok(Doc { nodes })
}

fn unquoted_matches(re: &Regex, s: &str, budget: &mut u64) -> Result<bool, String> {
    if !s.contains('=') {
        return Ok(false);
    }
    let chars: Vec<char> = s.chars().collect();
    match re.exec_at(&chars, 0, budget) {
        Ok(m) => Ok(m.is_some()),
        Err(RegexError::Budget) => Err(budget_msg()),
    }
}

fn detach(nodes: &mut [Node_], parent: usize, child: usize) {
    nodes[parent].kids.retain(|&k| k != child);
}

/// reparentChildren(source, parent): the children move, in order, to the end of parent.
fn reparent(nodes: &mut [Node_], source: usize, parent: usize) {
    let kids = std::mem::take(&mut nodes[source].kids);
    for k in kids {
        nodes[k].parent = NONE;
        if parent != NONE {
            nodes[k].parent = parent;
            nodes[parent].kids.push(k);
        }
    }
}

pub fn decode_text(s: &str) -> String {
    entities::decode(s, Mode::Legacy)
}

pub fn is_js_ws_only(s: &str) -> bool {
    js_ws_only(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// next_attr must find exactly what the pattern it replaces finds.
    #[test]
    fn next_attr_agrees_with_the_vm() {
        let re = raw_attr_regex();
        let alphabet: Vec<char> = "ab-_:=='\"  \n/<@1é".chars().collect();
        let mut seed = 0x2545f491u32;
        for _ in 0..200_000 {
            let mut data = vec![];
            for _ in 0..12 {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                data.push(alphabet[seed as usize % alphabet.len()]);
            }
            let vm = re.exec_at(&data, 0, &mut 1_000_000).unwrap().map(|m| (m[0].unwrap().1, m[1].unwrap(), m[2]));
            assert_eq!(next_attr(&data, 0), vm, "{:?}", data);
        }
    }

    /// fast_tag must agree with the regex VM everywhere it decides (None means "let the VM decide").
    #[test]
    fn fast_tag_agrees_with_the_vm() {
        let re = markup_regex(false);
        let alphabet: Vec<char> = "<>/\"' a=bA\n-!".chars().collect();
        let mut seed = 0x9e3779b9u32;
        let mut next = |n: usize| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed as usize % n
        };
        let mut decided = 0usize;
        for _ in 0..20000 {
            let len = 1 + next(14);
            let mut data: Vec<char> = (0..len).map(|_| alphabet[next(alphabet.len())]).collect();
            if next(2) == 0 {
                data.insert(0, '<');
            }
            for i in 0..data.len() {
                if data[i] != '<' || data.get(i + 1) == Some(&'!') {
                    continue;
                }
                let mut budget = 1_000_000u64;
                let fast = fast_tag(&data, i, &mut budget).unwrap();
                let mut vm_budget = 1_000_000u64;
                let mut scratch = crate::regex::Scratch::default();
                let vm = re.match_at(&data, i, &mut vm_budget, &mut scratch).unwrap();
                match fast {
                    Some(Some(caps)) => {
                        decided += 1;
                        assert_eq!(Some(caps), vm, "fast path differs from the VM on {:?} at {}", data.iter().collect::<String>(), i);
                    }
                    Some(None) => {
                        decided += 1;
                        assert_eq!(None, vm, "fast path says no match on {:?} at {}", data.iter().collect::<String>(), i);
                    }
                    None => {}
                }
            }
        }
        assert!(decided > 1000, "the fast path decided only {} cases", decided);
    }
}
