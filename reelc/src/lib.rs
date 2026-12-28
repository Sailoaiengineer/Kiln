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
pub fn result_json(r: &Result<Output, Diag>) -> String {
    fn s(v: &str) -> String {
        let mut o = String::with_capacity(v.len() + 2);
        o.push('"');
        for c in v.chars() {
            match c {
                '"' => o.push_str("\\\""),
                '\\' => o.push_str("\\\\"),
                '\n' => o.push_str("\\n"),
                '\r' => o.push_str("\\r"),
                '\t' => o.push_str("\\t"),
                c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
                c => o.push(c),
            }
        }
        o.push('"');
        o
    }
    fn opt(v: &Option<String>) -> String {
        v.as_deref().map(s).unwrap_or_else(|| "null".into())
    }
    fn diag(d: &Diag) -> String {
        let line = d.line.map(|l| l.to_string()).unwrap_or_else(|| "null".into());
        format!("{{\"message\":{},\"line\":{},\"tag\":{},\"fix\":{}}}", s(&d.message), line, opt(&d.tag), opt(&d.fix))
    }
    match r {
        Ok(o) => {
            let w: Vec<String> = o.warnings.iter().map(diag).collect();
            format!("{{\"ok\":true,\"html\":{},\"warnings\":[{}]}}", s(&o.html), w.join(","))
        }
        Err(d) => format!("{{\"ok\":false,\"error\":{}}}", diag(d)),
    }
}
