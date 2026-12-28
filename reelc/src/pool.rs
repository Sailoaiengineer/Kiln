//! The global allocator. Compiling makes very many small, short-lived strings, and a general malloc was almost half the
//! run time. Blocks up to 1 KB come from per-size free lists carved out of 64 KB chunks; larger ones go to the system.
//! Chunks are kept for the next compile. The lists are per thread, so threads never share one; a block freed by another
//! thread simply joins that thread's list.
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::UnsafeCell;
use std::ptr::null_mut;

const CLASSES: usize = 7; // 16, 32, 64 .. 1024 bytes
const CHUNK: usize = 64 * 1024;

struct Lists {
    free: [*mut u8; CLASSES], // each free block starts with a pointer to the next one
    at: *mut u8,
    left: usize,
}
pub struct Pool;

thread_local! {
    // const and without a destructor, so using it never allocates and works until the thread ends
    static LISTS: UnsafeCell<Lists> = const { UnsafeCell::new(Lists { free: [null_mut(); CLASSES], at: null_mut(), left: 0 }) };
}

fn class_of(l: &Layout) -> Option<usize> {
    if l.size() > 1024 || l.align() > 16 {
        return None;
    }
    Some(l.size().max(16).next_power_of_two().trailing_zeros() as usize - 4)
}

unsafe impl GlobalAlloc for Pool {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let Some(c) = class_of(&l) else { return System.alloc(l) };
        let p = &mut *LISTS.with(|l| l.get());
        let block = p.free[c];
        if !block.is_null() {
            p.free[c] = *(block as *mut *mut u8);
            return block;
        }
        let size = 16usize << c;
        if p.left < size {
            let chunk = System.alloc(Layout::from_size_align_unchecked(CHUNK, 16));
            if chunk.is_null() {
                return chunk;
            }
            p.at = chunk;
            p.left = CHUNK;
        }
        let block = p.at;
        p.at = block.add(size);
        p.left -= size;
        block
    }

    unsafe fn dealloc(&self, b: *mut u8, l: Layout) {
        let Some(c) = class_of(&l) else { return System.dealloc(b, l) };
        let p = &mut *LISTS.with(|l| l.get());
        *(b as *mut *mut u8) = p.free[c];
        p.free[c] = b;
    }

    unsafe fn realloc(&self, b: *mut u8, l: Layout, size: usize) -> *mut u8 {
        let new = Layout::from_size_align_unchecked(size, l.align());
        match (class_of(&l), class_of(&new)) {
            (Some(a), Some(b2)) if a == b2 => return b,
            (None, None) => return System.realloc(b, l, size),
            _ => {}
        }
        let to = self.alloc(new);
        if !to.is_null() {
            std::ptr::copy_nonoverlapping(b, to, l.size().min(size));
            self.dealloc(b, l);
        }
        to
    }
}
