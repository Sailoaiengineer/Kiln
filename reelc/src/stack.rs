//! A stack guard for the recursive walks: the expression parser, the evaluator and value printing. A walk that
//! would go more than STACK_LIMIT bytes down fails with the message V8 gives for the same recursion, instead of
//! overflowing. A native overflow aborts the process, and the wasm build's shadow stack (1 MB) traps.
use std::cell::Cell;

/// Bytes of stack one compile may use: 6 MB on the native main thread (8 MB). Wasm call frames live on V8's machine
/// stack, about 984 KB on the Node main thread (not the 1 MB shadow stack of .cargo/config.toml), so 512 KB there.
#[cfg(target_arch = "wasm32")]
pub const STACK_LIMIT: usize = 512 * 1024;
#[cfg(not(target_arch = "wasm32"))]
pub const STACK_LIMIT: usize = 6 << 20;

/// The message of a JS RangeError for runaway recursion (what compile.js reports for these walks)
pub const OVERFLOW: &str = "Maximum call stack size exceeded";

thread_local! {
    /// the address near the top of the stack when the compile started (0: not started, no guard)
    static BASE: Cell<usize> = const { Cell::new(0) };
}

/// Records the top of the stack for the compile that starts now.
pub fn begin() {
    let marker = 0u8;
    BASE.with(|b| b.set(std::hint::black_box(&marker) as *const u8 as usize));
}

/// True when the stack in use is past STACK_LIMIT. Cheap: one thread-local read and the address of a local.
#[inline(always)]
pub fn exhausted() -> bool {
    let marker = 0u8;
    let here = std::hint::black_box(&marker) as *const u8 as usize;
    let base = BASE.with(|b| b.get());
    base > here && base - here > STACK_LIMIT
}
