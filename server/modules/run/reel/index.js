// Reel -> index.html, inside Kiln. The compiler is reelc (Rust, built to reelc.wasm; source in reelc/).
// compileReel(files, entry) -> { html, warnings: [{ message, line }], error: null | { message, line, tag, fix } }
// Synchronous and never throws for bad Reel source. A trap (memory or stack exhaustion, a bug) becomes an
// error and the instance is replaced, so the next compile starts clean.
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

const WASM = new URL('./reelc.wasm', import.meta.url);
let compiled = null; // WebAssembly.Module, read on first use
let instance = null; // reused across compiles; dropped after a trap
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Bundle: u32 LE lengths and bytes: root, entry source, file count, then (path, text) pairs. */
function bundle(root, src, files, entry) {
  const prefix = root ? `${root}/` : '';
  const parts = [];
  const text = s => { const b = enc.encode(s); parts.push(u32(b.length), b); };
  text(root);
  text(src);
  const pairs = [...files.keys()].filter(p => p.startsWith(prefix) && p !== entry);
  parts.push(u32(pairs.length));
  for (const p of pairs) { text(p); text(files.get(p)); }
  const out = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of parts) { out.set(b, at); at += b.length; }
  return out;
}
const u32 = n => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };

const err = (message, line = null, tag = null, fix = null) => ({ html: null, warnings: [], error: { message, line, tag, fix } });

export function compileReel(files, entry) {
  const src = files.get(entry);
  if (src === undefined) return err(`${entry} not found`);
  const cut = entry.lastIndexOf('/');
  const root = cut < 0 ? '' : entry.slice(0, cut);
  let res;
  try {
    compiled ??= new WebAssembly.Module(readFileSync(WASM));
    instance ??= new WebAssembly.Instance(compiled, {});
    const { exports } = instance;
    const buf = bundle(root, src, files, entry);
    const p = exports.reel_alloc(buf.length);
    new Uint8Array(exports.memory.buffer, p, buf.length).set(buf);
    const n = exports.reel_run(p, buf.length);
    const q = exports.reel_out_ptr();
    res = JSON.parse(dec.decode(new Uint8Array(exports.memory.buffer, q, n)));
  } catch (e) {
    // a trap: out of wasm memory or stack, or a bug; the page is refused and the next compile starts fresh
    instance = null;
    return err(e instanceof WebAssembly.RuntimeError ? 'the page is too large or too deeply nested for the Reel compiler' : `the Reel compiler failed: ${e.message}`);
  }
  if (!res.ok) return err(res.error.message, res.error.line, res.error.tag, res.error.fix);
  return {
    html: res.html,
    warnings: res.warnings.map(w => ({ message: w.message, line: w.line })),
    error: null,
  };
}

// The server compiles pages here: the step limits stop endless pages, but one built to be slow can still take seconds, and
// on the main thread that would freeze Kiln for everyone. One worker, one page at a time; a page over TIME_MS is refused.
const TIME_MS = 2000;
const MAX_WAITING = 50;
// shortcut: one queue for all projects, upgrade: a queue per project if Reel pages have to wait
const waiting = []; // { key, files, entry, resolve, promise }
let worker = null;
let busy = null; // the job in the worker

/** compileReel's result as a promise. Requests for a page that is already waiting share its result. */
export function compileReelApart(projectId, files, entry) {
  const key = `${projectId}:${entry}`;
  const same = waiting.find((j) => j.key === key);
  if (same) { same.files = files; return same.promise; }
  if (waiting.length >= MAX_WAITING) return Promise.resolve(err('Too many Reel pages are compiling. Try again in a moment.'));
  const job = { key, files, entry };
  job.promise = new Promise((resolve) => { job.resolve = resolve; });
  waiting.push(job);
  next();
  return job.promise;
}

function next() {
  if (busy || !waiting.length) return;
  const job = busy = waiting.shift();
  const w = worker ??= new Worker(new URL('./worker.js', import.meta.url));
  const done = (result, broken) => {
    clearTimeout(timer);
    w.off('message', onMessage);
    if (broken) { worker = null; w.terminate(); } else w.off('error', onError);
    busy = null;
    job.resolve(result);
    next();
  };
  const onMessage = (result) => done(result, false);
  const onError = (e) => { if (busy === job) done(err(`the Reel compiler failed: ${e.message}`), true); }; // stays on a terminated worker, so a late error is never unhandled
  w.on('message', onMessage);
  w.on('error', onError);
  w.unref(); // after the listeners, which would hold the process open: an idle worker must not
  const timer = setTimeout(() => done(err(`the page took longer than ${TIME_MS / 1000} seconds to compile`), true), TIME_MS);
  w.postMessage({ files: new Map(textFiles(job.files, job.entry)), entry: job.entry });
}

// Only what the page can read: the project's text files at or under its folder.
function* textFiles(files, entry) {
  const cut = entry.lastIndexOf('/');
  for (const p of files.keys()) {
    const text = p.startsWith(entry.slice(0, cut + 1)) ? files.get(p) : undefined;
    if (text !== undefined) yield [p, text];
  }
}
