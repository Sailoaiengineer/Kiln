// Differential test: compile.js (the reference, in-process) against reelc (--json, native binary) on the
// same folder. Usage:
//   node tools/diff.mjs <reel-dir> [--reelc target/release/reelc] [--recorded cases.jsonl]
//                       [--edge] [--fuzz N] [--expr N] [--seed S] [--max-show 5]
// Exit 1 when any case differs. A case whose reference throws a non-Reel error is reported as a crash
// and not compared (compile.js has no message for those).
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EDGE_CASES } from './cases-edge.mjs';
import { SCENE_CASES } from './cases-scene.mjs';
import { SCENE_NAME_CASES } from './cases-scene-names.mjs';
import { genMarkup, genExpr, genJsonText, PRNG } from './gen.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i < 0 ? def : args[i + 1]; };
const flag = name => args.includes(name);
const reelDir = resolve(args[0] || '/home/user/reel');
const reelc = resolve(opt('--reelc', join(dirname(fileURLToPath(import.meta.url)), '../target/release/reelc')));
const maxShow = +opt('--max-show', 5);
const { compile, ReelError } = await import(pathToFileURL(join(reelDir, 'compiler/compile.js')).href);
const work = mkdtempSync(join(tmpdir(), 'reelc-diff-'));

function materialise(i, files) {
  const dir = join(work, `c${i}`);
  mkdirSync(dir, { recursive: true });
  for (const [p, content] of Object.entries(files)) {
    const full = join(dir, p);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

const splitLine = s => {
  const m = /^line (\d+): /.exec(s);
  return m ? { line: +m[1], message: s.slice(m[0].length) } : { line: null, message: s };
};

// compile.js evaluates with sloppy-mode `new Function`: an expression like {x = 1} creates a global that
// later compiles then see. Each reference run removes the globals it created, so cases stay independent.
function runRef(src, dir) {
  const before = new Set(Object.getOwnPropertyNames(globalThis));
  try {
    const r = compile(src, { root: dir });
    return { ok: true, html: r.html, warnings: r.warnings.map(splitLine) };
  } catch (e) {
    if (!(e instanceof ReelError)) return { crash: `${e.constructor.name}: ${e.message.split('\n')[0]}` };
    const pre = splitLine(e.message);
    return { ok: false, error: { message: pre.message, line: e.line ?? pre.line ?? null, tag: e.tag ?? null } };
  } finally {
    for (const k of Object.getOwnPropertyNames(globalThis)) if (!before.has(k)) delete globalThis[k];
  }
}

const WASM_MODE = process.argv.includes('--wasm');
const { compileReel } = WASM_MODE ? await import(pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), '../../server/modules/run/reel/index.js')).href) : {};
/** the same files as a Map, for compileReel (every file under the folder) */
function folderMap(dir) {
  const files = new Map();
  const walk = (d, rel) => { for (const f of readdirSync(d)) { const p = join(d, f); const r = rel ? `${rel}/${f}` : f; if (statSync(p).isDirectory()) walk(p, r); else files.set(r, readFileSync(p, 'utf8')); } };
  walk(dir, '');
  return files;
}

function runRust(dir) {
  if (WASM_MODE) {
    const r = compileReel(folderMap(dir), 'index.reel');
    return r.error ? { ok: false, error: { message: r.error.message, line: r.error.line, tag: r.error.tag } }
      : { ok: true, html: r.html, warnings: r.warnings };
  }
  const out = execFileSync(reelc, ['--json', dir], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out);
}

const norm = r => (r.ok ? { ok: true, html: r.html, warnings: r.warnings.map(w => ({ message: w.message, line: w.line ?? null })) }
  : { ok: false, error: { message: r.error.message, line: r.error.line ?? null, tag: r.error.tag ?? null } });

function diffOf(a, b) {
  if (a.ok !== b.ok) return `ok: ref=${a.ok} rust=${b.ok}`;
  if (a.ok) {
    if (a.html !== b.html) {
      let i = 0; while (i < a.html.length && a.html[i] === b.html[i]) i++;
      return `html differs at ${i}: ref ${JSON.stringify(a.html.slice(i - 40, i + 60))} | rust ${JSON.stringify(b.html.slice(i - 40, i + 60))}`;
    }
    if (JSON.stringify(a.warnings) !== JSON.stringify(b.warnings)) return `warnings: ref ${JSON.stringify(a.warnings)} rust ${JSON.stringify(b.warnings)}`;
    return null;
  }
  const ea = a.error, eb = b.error;
  if (ea.message !== eb.message || ea.line !== eb.line || ea.tag !== eb.tag) return `error: ref ${JSON.stringify(ea)} rust ${JSON.stringify(eb)}`;
  return null;
}

const stats = { total: 0, same: 0, ok: 0, err: 0, crash: 0, diff: 0, intended: 0 };
const shown = [];
const crashes = [];
let caseNo = 0;
function check(label, src, files = {}, intended = null) {
  stats.total++;
  const dir = materialise(caseNo++, { ...files, 'index.reel': src });
  const ref = runRef(src, dir);
  if (ref.crash) { stats.crash++; if (crashes.length < 6) crashes.push(`${label}: ${ref.crash}`); return; }
  const rust = runRust(dir);
  const b = rust.ok ? { ok: true, html: rust.html, warnings: rust.warnings } : { ok: false, error: rust.error };
  const d = diffOf(norm(ref), norm(b));
  // an unsupported construct (named by reelc) is intended when compile.js accepted the source
  const unsupported = !rust.ok && /not supported in Reel expressions/.test(rust.error?.message ?? '');
  if (d && (intended || unsupported)) {
    stats.intended++;
  } else if (d) {
    stats.diff++;
    if (shown.length < maxShow) shown.push(`${label}\n  src: ${JSON.stringify(src).slice(0, 400)}\n  ${d.slice(0, 900)}`);
  } else {
    stats.same++;
    if (ref.ok) stats.ok++; else stats.err++;
  }
  if (!flag('--keep')) rmSync(dir, { recursive: true, force: true });
}

if (opt('--recorded', null)) {
  const lines = readFileSync(opt('--recorded', null), 'utf8').split('\n').filter(Boolean);
  lines.forEach((l, i) => { const c = JSON.parse(l); check(`recorded#${i} ${c.name || ''}`, c.src, c.files || {}); });
}
if (flag('--edge')) [...EDGE_CASES, ...SCENE_CASES, ...SCENE_NAME_CASES].slice(0, +opt("--edge-max", 1e9)).forEach((c, i) => check(`edge#${i} ${c.name || ''}`, c.src, c.files || {}, c.intended || null));
const seed = +opt('--seed', 1);
if (opt('--fuzz', null)) {
  const rng = new PRNG(seed);
  for (let i = 0; i < +opt('--fuzz', 0); i++) check(`fuzz#${i}`, genMarkup(rng));
}
if (opt('--data', null)) {
  // JSON for <data src>: parse results and V8 error wording
  const rng = new PRNG(seed + 11);
  for (let i = 0; i < +opt('--data', 0); i++) {
    check(`data#${i}`, `<reel title="t"><data src="x.json" as="a" /><p>{JSON.stringify(a)}</p></reel>`, { 'x.json': genJsonText(rng) });
  }
}
if (opt('--expr', null)) {
  const rng = new PRNG(seed + 7);
  for (let i = 0; i < +opt('--expr', 0); i++) {
    const e = genExpr(rng);
    const v = rng.pick(['text', 'attr', 'if', 'each']);
    const src = v === 'text' ? `<reel title="t"><p>{${e}}</p></reel>`
      : v === 'attr' ? `<reel title="t"><p title="${e.replace(/"/g, '&quot;')}" data-x="a{${e}}b">x</p></reel>`
      : v === 'if' ? `<reel title="t"><if test="${e.replace(/"/g, '&quot;')}"><p>yes</p></if><else><p>no</p></else></reel>`
      : `<reel title="t"><each in="${e.replace(/"/g, '&quot;')}" as="v"><b>{v}</b></each></reel>`;
    check(`expr#${i} ${v} ${e}`, src);
  }
}
rmSync(work, { recursive: true, force: true });
console.log(JSON.stringify(stats));
for (const s of shown) console.log('DIFF ' + s);
for (const c of crashes) console.log('REF-CRASH ' + c);
process.exitCode = stats.diff ? 1 : 0;
