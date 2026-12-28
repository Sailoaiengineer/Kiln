//! A small backtracking regex VM with JS (non-unicode-sets) semantics for the handful of
//! node-html-parser patterns Reel depends on. Explicit stack (no recursion) and a step budget,
//! so hostile input becomes an error instead of a hang or a stack overflow.

/// Buffers for Regex::exec_with, kept between calls.
#[derive(Default)]
pub struct Scratch {
    caps: Vec<Option<usize>>,
    stack: Vec<(usize, usize, bool, usize, Option<usize>)>,
}

#[derive(Clone, Debug)]
pub enum Item {
    Range(char, char),
    Ws,
    NonWs,
}

/// A character class; `neg` is set for [^...].
#[derive(Clone, Debug)]
pub struct Set {
    pub items: Vec<Item>,
    pub neg: bool,
}

impl Set {
    pub fn matches(&self, c: char) -> bool {
        let hit = self.items.iter().any(|it| match it {
            Item::Range(a, b) => *a <= c && c <= *b,
            Item::Ws => is_ws(c),
            Item::NonWs => !is_ws(c),
        });
        hit != self.neg
    }
}

/// JS \s: WhiteSpace and LineTerminator code points.
pub fn is_ws(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}'
        | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

#[derive(Clone, Debug)]
pub enum Node {
    Char(char),
    Set(Set),
    Seq(Vec<Node>),
    Alt(Vec<Node>),
    /// min..=max repetitions (max None = unbounded), greedy or lazy
    Rep(Box<Node>, u32, Option<u32>, bool),
    Group(Box<Node>, usize),
    Start,
    End,
}

#[derive(Clone, Debug)]
enum Inst {
    Char(char),
    Set(usize),
    Split(usize, usize),
    Jmp(usize),
    Save(usize),
    Start,
    End,
    Match,
}

#[derive(Debug)]
pub struct Regex {
    prog: Vec<Inst>,
    sets: Vec<Set>,
    pub ngroups: usize,
    /// the character every match must start with, when there is one (a scan prefilter)
    first: Option<char>,
}

/// The literal every match of `n` starts with, if it has one.
fn first_char(n: &Node) -> Option<char> {
    match n {
        Node::Char(c) => Some(*c),
        Node::Seq(v) => v.first().and_then(first_char),
        Node::Alt(v) => {
            let f = first_char(v.first()?)?;
            v.iter().all(|a| first_char(a) == Some(f)).then_some(f)
        }
        Node::Group(inner, _) => first_char(inner),
        Node::Rep(inner, min, _, _) if *min >= 1 => first_char(inner),
        _ => None,
    }
}

#[derive(Debug, PartialEq)]
pub enum RegexError {
    /// the step budget ran out (pathological backtracking); the caller turns this into a compile error
    Budget,
}

fn emit_node(n: &Node, prog: &mut Vec<Inst>, sets: &mut Vec<Set>) {
    match n {
        Node::Char(c) => prog.push(Inst::Char(*c)),
        Node::Set(s) => {
            sets.push(s.clone());
            prog.push(Inst::Set(sets.len() - 1));
        }
        Node::Seq(v) => v.iter().for_each(|x| emit_node(x, prog, sets)),
        Node::Alt(v) => {
            // Split(a, next) chain; each alternative jumps to the end
            let mut jumps = vec![];
            for (i, alt) in v.iter().enumerate() {
                if i + 1 < v.len() {
                    let split = prog.len();
                    prog.push(Inst::Split(0, 0));
                    emit_node(alt, prog, sets);
                    jumps.push(prog.len());
                    prog.push(Inst::Jmp(0));
                    let next = prog.len();
                    prog[split] = Inst::Split(split + 1, next);
                } else {
                    emit_node(alt, prog, sets);
                }
            }
            let end = prog.len();
            for j in jumps {
                prog[j] = Inst::Jmp(end);
            }
        }
        Node::Rep(inner, min, max, greedy) => {
            for _ in 0..*min {
                emit_node(inner, prog, sets);
            }
            match max {
                None => {
                    let top = prog.len();
                    prog.push(Inst::Split(0, 0));
                    emit_node(inner, prog, sets);
                    prog.push(Inst::Jmp(top));
                    let end = prog.len();
                    prog[top] = if *greedy { Inst::Split(top + 1, end) } else { Inst::Split(end, top + 1) };
                }
                Some(mx) => {
                    let mut splits = vec![];
                    for _ in *min..*mx {
                        splits.push(prog.len());
                        prog.push(Inst::Split(0, 0));
                        emit_node(inner, prog, sets);
                    }
                    let end = prog.len();
                    for s in splits {
                        prog[s] = if *greedy { Inst::Split(s + 1, end) } else { Inst::Split(end, s + 1) };
                    }
                }
            }
        }
        Node::Group(inner, idx) => {
            prog.push(Inst::Save(idx * 2));
            emit_node(inner, prog, sets);
            prog.push(Inst::Save(idx * 2 + 1));
        }
        Node::Start => prog.push(Inst::Start),
        Node::End => prog.push(Inst::End),
    }
}

impl Regex {
    /// `root` is the whole pattern; capture group 0 is added around it.
    pub fn new(root: Node, ngroups: usize) -> Regex {
        let mut prog = vec![];
        let mut sets = vec![];
        prog.push(Inst::Save(0));
        emit_node(&root, &mut prog, &mut sets);
        prog.push(Inst::Save(1));
        prog.push(Inst::Match);
        Regex { prog, sets, ngroups: ngroups + 1, first: first_char(&root) }
    }

    /// First match at or after `from` (like RegExp.prototype.exec with the g flag). Returns the capture
    /// slots as (start, end) char indexes; group 0 is the whole match.
    pub fn exec_at(&self, input: &[char], from: usize, budget: &mut u64) -> Result<Option<Vec<Option<(usize, usize)>>>, RegexError> {
        self.exec_with(input, from, budget, &mut Scratch::default())
    }

    /// exec_at with buffers the caller reuses across calls.
    pub fn exec_with(&self, input: &[char], from: usize, budget: &mut u64, scratch: &mut Scratch) -> Result<Option<Vec<Option<(usize, usize)>>>, RegexError> {
        for s in from..=input.len() {
            if let Some(f) = self.first {
                if s >= input.len() || input[s] != f {
                    continue;
                }
            }
            if let Some(m) = self.run_from(input, s, budget, scratch)? {
                return Ok(Some(m));
            }
        }
        Ok(None)
    }

    /// A match that starts exactly at `s` (None when there is none there).
    pub fn match_at(&self, input: &[char], s: usize, budget: &mut u64, scratch: &mut Scratch) -> Result<Option<Vec<Option<(usize, usize)>>>, RegexError> {
        self.run_from(input, s, budget, scratch)
    }

    fn run_from(&self, input: &[char], s: usize, budget: &mut u64, scratch: &mut Scratch) -> Result<Option<Vec<Option<(usize, usize)>>>, RegexError> {
        let nslots = self.ngroups * 2;
        scratch.caps.clear();
        scratch.caps.resize(nslots, None);
        let caps = &mut scratch.caps;
        let stack = &mut scratch.stack;
        // a frame is (pc, pos, is_restore, slot, old)
        {
            caps.iter_mut().for_each(|c| *c = None);
            stack.clear();
            stack.push((0, s, false, 0, None));
            while let Some((pc0, pos0, restore, slot, old)) = stack.pop() {
                if restore {
                    caps[slot] = old;
                    continue;
                }
                let (mut pc, mut pos) = (pc0, pos0);
                loop {
                    if *budget == 0 {
                        return Err(RegexError::Budget);
                    }
                    *budget -= 1;
                    let ok = match &self.prog[pc] {
                        Inst::Char(c) => {
                            if pos < input.len() && input[pos] == *c { pos += 1; pc += 1; true } else { false }
                        }
                        Inst::Set(i) => {
                            if pos < input.len() && self.sets[*i].matches(input[pos]) { pos += 1; pc += 1; true } else { false }
                        }
                        Inst::Split(a, b) => {
                            stack.push((*b, pos, false, 0, None));
                            pc = *a;
                            true
                        }
                        Inst::Jmp(a) => {
                            pc = *a;
                            true
                        }
                        Inst::Save(slot) => {
                            stack.push((0, 0, true, *slot, caps[*slot]));
                            caps[*slot] = Some(pos);
                            pc += 1;
                            true
                        }
                        Inst::Start => { if pos == 0 { pc += 1; true } else { false } }
                        Inst::End => { if pos == input.len() { pc += 1; true } else { false } }
                        Inst::Match => {
                            let out = (0..self.ngroups)
                                .map(|g| match (caps[g * 2], caps[g * 2 + 1]) {
                                    (Some(a), Some(b)) => Some((a, b)),
                                    _ => None,
                                })
                                .collect();
                            return Ok(Some(out));
                        }
                    };
                    if !ok {
                        break;
                    }
                    if stack.len() > 4_000_000 {
                        return Err(RegexError::Budget);
                    }
                }
            }
        }
        Ok(None)
    }
}

// ---- small builders so the patterns read like the regexes they replace ----

pub fn ch(c: char) -> Node {
    Node::Char(c)
}
pub fn range(a: char, b: char) -> Item {
    Item::Range(a, b)
}
pub fn class(items: Vec<Item>, neg: bool) -> Node {
    Node::Set(Set { items, neg })
}
pub fn star(n: Node) -> Node {
    Node::Rep(Box::new(n), 0, None, true)
}
pub fn lazy(n: Node) -> Node {
    Node::Rep(Box::new(n), 0, None, false)
}
pub fn plus(n: Node) -> Node {
    Node::Rep(Box::new(n), 1, None, true)
}
pub fn opt(n: Node) -> Node {
    Node::Rep(Box::new(n), 0, Some(1), true)
}
pub fn seq(v: Vec<Node>) -> Node {
    Node::Seq(v)
}
pub fn alt(v: Vec<Node>) -> Node {
    Node::Alt(v)
}
pub fn group(n: Node, idx: usize) -> Node {
    Node::Group(Box::new(n), idx)
}
pub fn text(s: &str) -> Node {
    Node::Seq(s.chars().map(Node::Char).collect())
}
