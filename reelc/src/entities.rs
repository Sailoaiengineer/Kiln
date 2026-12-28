//! HTML entity decoding: a port of the `entities` decoder that node-html-parser uses
//! (same packed trie in gen.rs, same legacy/attribute rules), so decoded text is identical.
use crate::gen::{DECODE_MAP, HTML_TREE};

#[derive(Clone, Copy, PartialEq)]
pub enum Mode {
    Legacy,
    Attribute,
}

const VALUE_LENGTH: u16 = 0xC000;
const FLAG13: u16 = 0x2000;
const BRANCH_LENGTH: u16 = 0x1FC0;
const JUMP_TABLE: u16 = 0x007F;

#[derive(Clone, Copy, PartialEq)]
enum State {
    EntityStart,
    NumericStart,
    NumericDecimal,
    NumericHex,
    NamedEntity,
}

struct Dec<'a> {
    input: &'a [u8],
    out: &'a mut String,
    state: State,
    consumed: usize,
    result: u64,
    tree_index: usize,
    excess: usize,
    mode: Mode,
    run_consumed: usize,
}

fn replace_code_point(cp: u64) -> u32 {
    if (0xD800..=0xDFFF).contains(&cp) || cp > 1114111 {
        return 0xFFFD;
    }
    for (a, b) in DECODE_MAP {
        if *a as u64 == cp {
            return *b;
        }
    }
    cp as u32
}

fn push_cp(out: &mut String, cp: u32) {
    out.push(char::from_u32(cp).unwrap_or('\u{FFFD}'));
}

fn is_ascii_alnum(c: u8) -> bool {
    c.is_ascii_alphanumeric()
}

fn determine_branch(current: u16, node: usize, ch: u8) -> i64 {
    let branch_count = ((current & BRANCH_LENGTH) >> 7) as usize;
    let jump = (current & JUMP_TABLE) as i64;
    let ch = ch as i64;
    if branch_count == 0 {
        return if jump != 0 && ch == jump { node as i64 } else { -1 };
    }
    if jump != 0 {
        let value = ch - jump;
        return if value < 0 || value >= branch_count as i64 { -1 } else { HTML_TREE[node + value as usize] as i64 - 1 };
    }
    let packed_slots = (branch_count + 1) >> 1;
    let (mut lo, mut hi) = (0i64, branch_count as i64 - 1);
    while lo <= hi {
        let mid = (lo + hi) >> 1;
        let word = HTML_TREE[node + (mid as usize >> 1)];
        let mid_key = ((word >> ((mid & 1) * 8)) & 255) as i64;
        if mid_key < ch {
            lo = mid + 1;
        } else if mid_key > ch {
            hi = mid - 1;
        } else {
            return HTML_TREE[node + packed_slots + mid as usize] as i64;
        }
    }
    -1
}

impl<'a> Dec<'a> {
    fn byte(&self, i: usize) -> Option<u8> {
        self.input.get(i).copied()
    }

    fn write(&mut self, offset: usize) -> i64 {
        match self.state {
            State::EntityStart => {
                if self.byte(offset) == Some(b'#') {
                    self.state = State::NumericStart;
                    self.consumed += 1;
                    return self.numeric_start(offset + 1);
                }
                self.state = State::NamedEntity;
                self.named(offset)
            }
            State::NumericStart => self.numeric_start(offset),
            State::NumericDecimal => self.numeric_decimal(offset),
            State::NumericHex => self.numeric_hex(offset),
            State::NamedEntity => self.named(offset),
        }
    }

    fn numeric_start(&mut self, offset: usize) -> i64 {
        let Some(c) = self.byte(offset) else { return -1 };
        if (c | 0x20) == b'x' {
            self.state = State::NumericHex;
            self.consumed += 1;
            return self.numeric_hex(offset + 1);
        }
        self.state = State::NumericDecimal;
        self.numeric_decimal(offset)
    }

    fn numeric_hex(&mut self, mut offset: usize) -> i64 {
        while let Some(c) = self.byte(offset) {
            if c.is_ascii_digit() || (b'a'..=b'f').contains(&(c | 0x20)) && c.is_ascii_alphabetic() {
                let digit = if c <= b'9' { (c - b'0') as u64 } else { ((c | 0x20) - b'a' + 10) as u64 };
                self.result = self.result.saturating_mul(16).saturating_add(digit);
                self.consumed += 1;
                offset += 1;
            } else {
                return self.emit_numeric(Some(c), 3);
            }
        }
        -1
    }

    fn numeric_decimal(&mut self, mut offset: usize) -> i64 {
        while let Some(c) = self.byte(offset) {
            if c.is_ascii_digit() {
                self.result = self.result.saturating_mul(10).saturating_add((c - b'0') as u64);
                self.consumed += 1;
                offset += 1;
            } else {
                return self.emit_numeric(Some(c), 2);
            }
        }
        -1
    }

    fn emit_numeric(&mut self, last: Option<u8>, expected: usize) -> i64 {
        if self.consumed <= expected {
            return 0;
        }
        if last == Some(b';') {
            self.consumed += 1;
        }
        push_cp(self.out, replace_code_point(self.result));
        self.consumed as i64
    }

    fn named(&mut self, mut offset: usize) -> i64 {
        let tree = &HTML_TREE;
        let mut current = tree[self.tree_index];
        let mut value_length = (current & VALUE_LENGTH) >> 14;
        while offset < self.input.len() {
            if value_length == 0 && (current & FLAG13) != 0 {
                let run_length = ((current & BRANCH_LENGTH) >> 7) as usize;
                if self.run_consumed == 0 {
                    let first = (current & JUMP_TABLE) as u8;
                    if self.input[offset] != first {
                        return if self.result == 0 { 0 } else { self.emit_not_terminated() };
                    }
                    offset += 1;
                    self.excess += 1;
                    self.run_consumed += 1;
                }
                while self.run_consumed < run_length {
                    if offset >= self.input.len() {
                        return -1;
                    }
                    let idx = self.run_consumed - 1;
                    let packed = tree[self.tree_index + 1 + (idx >> 1)];
                    let expected = if idx % 2 == 0 { (packed & 255) as u8 } else { ((packed >> 8) & 255) as u8 };
                    if self.input[offset] != expected {
                        self.run_consumed = 0;
                        return if self.result == 0 { 0 } else { self.emit_not_terminated() };
                    }
                    offset += 1;
                    self.excess += 1;
                    self.run_consumed += 1;
                }
                self.run_consumed = 0;
                self.tree_index += 1 + (run_length >> 1);
                current = tree[self.tree_index];
                value_length = (current & VALUE_LENGTH) >> 14;
            }
            if offset >= self.input.len() {
                break;
            }
            let ch = self.input[offset];
            if ch == b';' && value_length != 0 && (current & FLAG13) != 0 {
                return self.emit_named_data(self.tree_index, value_length, self.consumed + self.excess);
            }
            let next = determine_branch(current, self.tree_index + (value_length.max(1) as usize), ch);
            if next < 0 {
                let attr_stop = self.mode == Mode::Attribute && (value_length == 0 || ch == b'=' || is_ascii_alnum(ch));
                return if self.result == 0 || attr_stop { 0 } else { self.emit_not_terminated() };
            }
            self.tree_index = next as usize;
            current = tree[self.tree_index];
            value_length = (current & VALUE_LENGTH) >> 14;
            if value_length != 0 {
                if ch == b';' {
                    return self.emit_named_data(self.tree_index, value_length, self.consumed + self.excess);
                }
                if (current & FLAG13) == 0 {
                    self.result = self.tree_index as u64;
                    self.consumed += self.excess;
                    self.excess = 0;
                }
            }
            offset += 1;
            self.excess += 1;
        }
        -1
    }

    fn emit_not_terminated(&mut self) -> i64 {
        let value_length = (HTML_TREE[self.result as usize] & VALUE_LENGTH) >> 14;
        self.emit_named_data(self.result as usize, value_length, self.consumed);
        self.consumed as i64
    }

    fn emit_named_data(&mut self, result: usize, value_length: u16, consumed: usize) -> i64 {
        let cp = if value_length == 1 { HTML_TREE[result] & !(VALUE_LENGTH | FLAG13) } else { HTML_TREE[result + 1] };
        push_cp(self.out, cp as u32);
        if value_length == 3 {
            push_cp(self.out, HTML_TREE[result + 2] as u32);
        }
        consumed as i64
    }

    fn end(&mut self) -> i64 {
        match self.state {
            State::NamedEntity => {
                if self.result != 0 && (self.mode != Mode::Attribute || self.result == self.tree_index as u64) {
                    self.emit_not_terminated()
                } else {
                    0
                }
            }
            State::NumericDecimal => self.emit_numeric(None, 2),
            State::NumericHex => self.emit_numeric(None, 3),
            State::NumericStart | State::EntityStart => 0,
        }
    }
}

/// decodeHTML (Legacy) / decodeHTMLAttribute (Attribute), exactly as node-html-parser calls them.
/// Text without a '&' is returned as it is.
pub fn decode(input: &str, mode: Mode) -> std::borrow::Cow<'_, str> {
    if !input.contains('&') {
        return std::borrow::Cow::Borrowed(input);
    }
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut last = 0usize;
    let mut off = 0usize;
    while let Some(p) = bytes[off..].iter().position(|&b| b == b'&').map(|i| i + off) {
        out.push_str(&input[last..p]);
        let mut dec = Dec { input: bytes, out: &mut out, state: State::EntityStart, consumed: 1, result: 0, tree_index: 0, excess: 1, mode, run_consumed: 0 };
        let len = dec.write(p + 1);
        if len < 0 {
            last = p + dec.end() as usize;
            break;
        }
        last = p + len as usize;
        off = if len == 0 { last + 1 } else { last };
        if off > bytes.len() {
            break;
        }
    }
    out.push_str(&input[last.min(input.len())..]);
    std::borrow::Cow::Owned(out)
}
