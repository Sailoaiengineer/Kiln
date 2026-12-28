// Reel -> index.html, inside Kiln. The compiler is reelc (Rust, built to reelc.wasm; source in reelc/).
// compileReel(files, entry) -> { html, warnings: [{ message, line }], error: null | { message, line, tag, fix } }
// Synchronous and never throws for bad Reel source. A trap (memory or stack exhaustion, a bug) becomes an
// error and the instance is replaced, so the next compile starts clean.
import { readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { Worker, isMainThread } from 'node:worker_threads';
import { availableParallelism } from 'node:os';

const WASM = new URL('./reelc.wasm', import.meta.url);
let compiled = null; // WebAssembly.Module, read on first use
let instance = null; // reused across compiles; dropped after a trap
const enc = new TextEncoder();
const dec = new TextDecoder();

const err = (message, line = null, tag = null, fix = null) => ({ html: null, warnings: [], error: { message, line, tag, fix } });

/** The page as the compiler reads it: the Reel root, the entry's source, and the text files under the root (never outside it). */
function pageInputs(files, entry) {
  const cut = entry.lastIndexOf('/');
  const root = cut < 0 ? '' : entry.slice(0, cut);
  const prefix = root ? `${root}/` : '';
  const src = files.get(entry);
  const pairs = [];
  for (const p of files.keys()) { // keys() and get() only: the preview passes no real Map, and reads just the texts asked for
    if (p === entry || !p.startsWith(prefix)) continue;
    const text = files.get(p);
    if (typeof text === 'string') pairs.push([p, text]);
  }
  return { root, src: typeof src === 'string' ? src : undefined, pairs };
}

/** The bundle wasm.rs reads: u32 LE lengths and UTF-8 bytes: root, source, file count, then (path, text) pairs. */
function bundle({ root, src, pairs }) {
  const strings = [root, src];
  for (const [p, t] of pairs) strings.push(p, t);
  const sizes = strings.map(s => Buffer.byteLength(s));
  const out = new Uint8Array(4 + sizes.reduce((n, b) => n + 4 + b, 0)); // exact size: each string is encoded straight into place
  const dv = new DataView(out.buffer);
  let at = 0;
  const put = i => {
    dv.setUint32(at, sizes[i], true);
    enc.encodeInto(strings[i], out.subarray(at + 4, at + 4 + sizes[i]));
    at += 4 + sizes[i];
  };
  put(0);
  put(1);
  dv.setUint32(at, pairs.length, true);
  at += 4;
  for (let i = 2; i < strings.length; i++) put(i);
  return out;
}

/** Runs the compiler on a bundle. Returns its meta (see wasm.rs) and the html bytes: a view into wasm memory, valid until the next compile. */
export function compileBytes(buf) {
  try {
    compiled ??= new WebAssembly.Module(readFileSync(WASM));
    instance ??= new WebAssembly.Instance(compiled, {});
    const x = instance.exports;
    const p = x.reel_alloc(buf.length);
    new Uint8Array(x.memory.buffer, p, buf.length).set(buf);
    const n = x.reel_run(p, buf.length);
    const meta = JSON.parse(dec.decode(new Uint8Array(x.memory.buffer, x.reel_meta_ptr(), x.reel_meta_len())));
    return { meta, html: meta.ok ? new Uint8Array(x.memory.buffer, x.reel_out_ptr(), n) : null };
  } catch (e) {
    // a trap: out of wasm memory or stack, or a bug; the page is refused and the next compile starts fresh
    instance = null;
    const message = e instanceof WebAssembly.RuntimeError ? 'the page is too large or too deeply nested for the Reel compiler' : `the Reel compiler failed: ${e.message}`;
    return { meta: { ok: false, trap: true, error: { message } }, html: null };
  }
}

/** compileBytes's reply as compileReel's result. */
function result({ meta, html }) {
  if (!meta.ok) return err(meta.error.message, meta.error.line, meta.error.tag, meta.error.fix);
  return { html: dec.decode(html), warnings: meta.warnings.map(w => ({ message: w.message, line: w.line })), error: null };
}

export function compileReel(files, entry) {
  const page = pageInputs(files, entry);
  if (page.src === undefined) return err(`${entry} not found`);
  return result(compileBytes(bundle(page)));
}

// The server compiles pages in a worker: the step limits stop endless pages, but one built to be slow can still take
// seconds, and on the main thread that would freeze Kiln for everyone. A few workers, one page each; a page over TIME_MS is refused.
// More than one, so one person's slow page does not hold up everyone else's.
const TIME_MS = 2000;
const MAX_WAITING = 50;
const RECENT = 16; // unchanged pages: the last results, by project and entry (the least recently used goes first)
const RECENT_TEXT = 8 << 20; // a page with more text than this is not kept
const WORKERS = Math.max(1, Math.min(4, availableParallelism() - 1));
// shortcut: one queue for all projects, upgrade: a queue per project if Reel pages have to wait
const waiting = []; // { key, page, promise, resolve }
const recent = new Map(); // key -> { page, result }
let running = 0; // jobs in workers
// One is started when the module loads (the first page would otherwise wait ~25 ms for Node to start it), the rest on demand.
const idle = isMainThread ? [spawn()] : [];

function spawn() {
  const w = new Worker(new URL('./worker.js', import.meta.url));
  w.on('error', () => { const i = idle.indexOf(w); if (i >= 0) idle.splice(i, 1); }); // an idle worker that dies is replaced on demand
  w.unref(); // an idle worker must not hold the process open
  return w;
}

/** The last result for this page, when its inputs are the same text as then; null otherwise. */
function recall(key, page) {
  const hit = recent.get(key);
  if (!hit || hit.page.root !== page.root || hit.page.src !== page.src || hit.page.pairs.length !== page.pairs.length) return null;
  if (!hit.page.pairs.every(([p, t], i) => p === page.pairs[i][0] && t === page.pairs[i][1])) return null;
  recent.delete(key);
  recent.set(key, hit);
  return hit.result;
}

function remember(key, page, result) {
  if (page.src.length + page.pairs.reduce((n, [, t]) => n + t.length, 0) > RECENT_TEXT) return;
  recent.delete(key);
  recent.set(key, { page, result });
  if (recent.size > RECENT) recent.delete(recent.keys().next().value);
}

/** compileReel's result as a promise. Requests for a page that is already waiting share its result. */
export function compileReelApart(projectId, files, entry) {
  const page = pageInputs(files, entry);
  if (page.src === undefined) return Promise.resolve(err(`${entry} not found`));
  const key = `${projectId}:${entry}`;
  const again = recall(key, page);
  if (again) return Promise.resolve(again);
  const same = waiting.find((j) => j.key === key);
  if (same) { same.page = page; return same.promise; }
  if (waiting.length >= MAX_WAITING) return Promise.resolve(err('Too many Reel pages are compiling. Try again in a moment.'));
  const job = { key, page };
  job.promise = new Promise((resolve) => { job.resolve = resolve; });
  waiting.push(job);
  next();
  return job.promise;
}

function next() {
  while (running < WORKERS && waiting.length) start(waiting.shift(), idle.pop() ?? spawn());
}

function start(job, w) {
  running++;
  // a trap is not kept: its result depends on what the instance compiled before
  const finish = (result, broken, keep) => {
    clearTimeout(timer);
    w.off('message', onMessage);
    w.off('error', onError);
    if (broken) w.terminate(); else idle.push(w);
    running--;
    if (keep) remember(job.key, job.page, result);
    job.resolve(result);
    next();
  };
  const onMessage = ({ meta, html }) => finish(result({ meta, html }), false, !meta.trap);
  const onError = (e) => finish(err(`the Reel compiler failed: ${e.message}`), true, false); // a late error is never unhandled: the worker keeps the listener spawn() gave it
  const timer = setTimeout(() => finish(err(`the page took longer than ${TIME_MS / 1000} seconds to compile`), true, false), TIME_MS);
  w.on('message', onMessage);
  w.on('error', onError);
  const buf = bundle(job.page);
  w.postMessage(buf, [buf.buffer]); // transferred, not cloned
}
