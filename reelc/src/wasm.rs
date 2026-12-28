//! wasm32 ABI (no imports, no wasm-bindgen). The host:
//!   1. p = reel_alloc(n); writes the bundle at p (see `decode`);
//!   2. h = reel_run(p, n): the length of the html, which is raw UTF-8 at reel_out_ptr() (not JSON-escaped);
//!   3. reel_meta_ptr() and reel_meta_len() give a small JSON: {"ok":true,"html":"","warnings":[..]} (html is
//!      empty here; the bytes are in step 2) or {"ok":false,"error":{..}}.
//! reel_run frees the bundle, so one instance can run many compiles. The host drops the instance after a
//! trap (out of memory, a stack overflow, a bug) and starts a fresh one.
use crate::{compile, result_json, Diag, Env, Output};
use std::cell::RefCell;
use std::collections::BTreeMap;

#[global_allocator]
static ALLOC: crate::pool::Pool = crate::pool::Pool;

thread_local! {
    static OUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static META: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Project files the compiler may read, by normalised project path.
struct Table(BTreeMap<String, String>);

impl Env for Table {
    fn read(&self, rel: &str) -> Option<String> {
        self.0.get(rel).cloned()
    }
    fn frame_count(&self, _seq: &str) -> Option<usize> {
        None
    }
    fn edge_color(&self, seq: &str) -> Result<String, String> {
        Err(format!("bg=\"auto\" needs the first frame of clip \"{}\", which the browser compiler cannot read (use bg=\"#hex\", or run the reelc command on the folder that has the frames)", seq))
    }
}

/// Bundle: u32 LE lengths and bytes: root, entry source, file count, then (path, text) pairs.
struct Reader<'a> {
    buf: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn bytes(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self.at.checked_add(n).ok_or("bundle is truncated")?;
        let s = self.buf.get(self.at..end).ok_or("bundle is truncated")?;
        self.at = end;
        Ok(s)
    }
    fn u32(&mut self) -> Result<usize, String> {
        let b = self.bytes(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize)
    }
    fn text(&mut self) -> Result<String, String> {
        let n = self.u32()?;
        Ok(String::from_utf8_lossy(self.bytes(n)?).into_owned())
    }
}

fn decode(buf: &[u8]) -> Result<(String, String, Table), String> {
    let mut r = Reader { buf, at: 0 };
    let root = r.text()?;
    let src = r.text()?;
    let count = r.u32()?;
    let mut files = BTreeMap::new();
    for _ in 0..count {
        let path = r.text()?;
        let body = r.text()?;
        if let Some(p) = crate::compile::normalize(&path) {
            files.insert(p, body);
        }
    }
    Ok((root, src, Table(files)))
}

/// The html bytes and the meta JSON for a bundle.
fn run(buf: &[u8]) -> (Vec<u8>, String) {
    match decode(buf) {
        Ok((root, src, table)) => match compile(&src, &root, &table) {
            Ok(o) => {
                let meta = result_json(&Ok(Output { html: String::new(), warnings: o.warnings }));
                (o.html.into_bytes(), meta)
            }
            Err(d) => (Vec::new(), result_json(&Err(d))),
        },
        Err(m) => (Vec::new(), result_json(&Err(Diag { message: m, line: None, tag: None, fix: None }))),
    }
}

#[no_mangle]
pub extern "C" fn reel_alloc(n: usize) -> *mut u8 {
    let mut v: Vec<u8> = Vec::with_capacity(n.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` must come from reel_alloc with at least `len` bytes written by the host.
#[no_mangle]
pub unsafe extern "C" fn reel_run(ptr: *mut u8, len: usize) -> usize {
    // reel_alloc made a buffer of capacity max(len, 1); taking it back frees it when this call ends
    let buf = Vec::from_raw_parts(ptr, len, len.max(1));
    let (html, meta) = run(&buf);
    drop(buf);
    let n = html.len();
    OUT.with(|o| *o.borrow_mut() = html);
    META.with(|m| *m.borrow_mut() = meta);
    n
}

#[no_mangle]
pub extern "C" fn reel_out_ptr() -> *const u8 {
    OUT.with(|o| o.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn reel_meta_ptr() -> *const u8 {
    META.with(|m| m.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn reel_meta_len() -> usize {
    META.with(|m| m.borrow().len())
}
