//! reelc: the Reel compiler. A port of compile.js (node-html-parser + Function-based expressions)
//! with its own HTML tree builder and a JS-subset expression evaluator. Byte-identical output.
pub mod builtins;
pub mod compile;
pub mod entities;
pub mod eval;
pub mod expr;
pub mod gen;
pub mod html;
pub mod json;
pub mod pool;
pub mod regex;
pub mod stack;
pub mod tags;
pub mod value;
#[cfg(target_arch = "wasm32")]
pub mod wasm;

/// A compile error or warning. `message` has no "line N:" prefix; `line` is 1-based when known.
#[derive(Clone, Debug, PartialEq)]
pub struct Diag {
    pub message: String,
    pub line: Option<usize>,
    pub tag: Option<String>,
    pub fix: Option<String>,
}

pub struct Output {
    pub html: String,
    pub warnings: Vec<Diag>,
}

/// What the compiler may read: files under the Reel root and the frames of a clip. Kiln supplies only
/// text files, so its frame answers are None and clips need an explicit frames="N".
pub trait Env {
    /// text of a file, `rel` normalised and relative to the project root (already joined with the Reel root)
    fn read(&self, rel: &str) -> Option<String>;
    /// number of .webp files in public/frames/<seq> (None when that folder does not exist)
    fn frame_count(&self, seq: &str) -> Option<usize>;
    /// "#rrggbb" edge colour of public/frames/<seq>/f_001.webp
    fn edge_color(&self, seq: &str) -> Result<String, String>;
}

/// Limits (see README): steps for expression evaluation and the compile walk, nesting depth, and the
/// output size. Memory is bounded by the wasm memory limit.
pub const MAX_STEPS: u64 = 20_000_000;
pub const MAX_DEPTH: usize = 200;
pub const MAX_OUTPUT: usize = 8 * 1024 * 1024;

/// Compiles the Reel source `src` whose Reel root is `root` ("" for the project root).
pub fn compile(src: &str, root: &str, env: &dyn Env) -> Result<Output, Diag> {
    compile::run(src, root, env)
}

/// JSON text of a compile result: {"ok":true,"html":..,"warnings":[..]} or {"ok":false,"error":{..}}.
/// One pass over the bytes: JSON escapes are ASCII, so the UTF-8 bytes of other text are copied as they are.
pub fn result_json(r: &Result<Output, Diag>) -> String {
    fn s(o: &mut String, v: &str) {
        o.push('"');
        let b = v.as_bytes();
        let mut last = 0;
        for (i, &c) in b.iter().enumerate() {
            let rep: &str = match c {
                b'"' => "\\\"",
                b'\\' => "\\\\",
                b'\n' => "\\n",
                b'\r' => "\\r",
                b'\t' => "\\t",
                c if c < 0x20 => {
                    const HEX: &[u8; 16] = b"0123456789abcdef";
                    o.push_str(&v[last..i]);
                    o.push_str("\\u00");
                    o.push(HEX[(c >> 4) as usize] as char);
                    o.push(HEX[(c & 15) as usize] as char);
                    last = i + 1;
                    continue;
                }
                _ => continue,
            };
            o.push_str(&v[last..i]);
            o.push_str(rep);
            last = i + 1;
        }
        o.push_str(&v[last..]);
        o.push('"');
    }
    fn opt(o: &mut String, v: &Option<String>) {
        match v {
            Some(x) => s(o, x),
            None => o.push_str("null"),
        }
    }
    fn diag(o: &mut String, d: &Diag) {
        o.push_str("{\"message\":");
        s(o, &d.message);
        o.push_str(",\"line\":");
        match d.line {
            Some(l) => o.push_str(&l.to_string()),
            None => o.push_str("null"),
        }
        o.push_str(",\"tag\":");
        opt(o, &d.tag);
        o.push_str(",\"fix\":");
        opt(o, &d.fix);
        o.push('}');
    }
    match r {
        Ok(out) => {
            let mut o = String::with_capacity(out.html.len() + 64);
            o.push_str("{\"ok\":true,\"html\":");
            s(&mut o, &out.html);
            o.push_str(",\"warnings\":[");
            for (i, w) in out.warnings.iter().enumerate() {
                if i > 0 {
                    o.push(',');
                }
                diag(&mut o, w);
            }
            o.push_str("]}");
            o
        }
        Err(d) => {
            let mut o = String::from("{\"ok\":false,\"error\":");
            diag(&mut o, d);
            o.push('}');
            o
        }
    }
}
