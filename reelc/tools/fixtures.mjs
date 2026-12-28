// Writes the parity fixtures Kiln's test reads (server/modules/run/reel/fixtures/*.json): each one is a
// folder of files plus what compile.js produced for it. Usage: node tools/fixtures.mjs <reel-dir> <out-dir>
import { readFileSync, readdirSync, statSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EDGE_CASES } from './cases-edge.mjs';
import { SCENE_CASES } from './cases-scene.mjs';

const [reelArg, outArg] = process.argv.slice(2);
const reel = resolve(reelArg);
const out = resolve(outArg);
const { compile, ReelError } = await import(pathToFileURL(join(reel, 'compiler/compile.js')).href);

const splitLine = s => { const m = /^line (\d+): /.exec(s); return m ? { line: +m[1], message: s.slice(m[0].length) } : { line: null, message: s }; };
function folder(dir) {
  const files = {};
  const walk = (d, rel) => { for (const f of readdirSync(d)) { const p = join(d, f); const r = rel ? `${rel}/${f}` : f; if (statSync(p).isDirectory()) { if (f !== 'public' && f !== 'node_modules') walk(p, r); } else if (/\.(reel|json|css|html|txt|js)$/.test(f)) files[r] = readFileSync(p, 'utf8'); } };
  walk(dir, '');
  return files;
}
function expect(files) {
  const dir = join(out, '.tmp-case');
  rmSync(dir, { recursive: true, force: true });
  for (const [p, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), t); }
  try {
    const r = compile(files['index.reel'], { root: dir });
    return { html: r.html, warnings: r.warnings.map(splitLine) };
  } catch (e) {
    if (!(e instanceof ReelError)) throw e;
    const pre = splitLine(e.message);
    return { error: { message: pre.message, line: e.line ?? pre.line ?? null, tag: e.tag ?? null } };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const cases = [];
for (const t of ['quote-site', 'client-quote', 'product', 'portfolio']) {
  cases.push({ name: `template ${t}`, files: folder(join(reel, 'templates', t)) });
}
const want = ['empty page', 'entities in text', 'legacy entities without semicolon', 'raw script', 'void tags', 'unclosed p and li', 'stray close tags', 'attr quoting variants', 'integer-like attr names order', 'expression basics', 'number formatting', 'number to fixed', 'string methods', 'array methods', 'sort is stable and mutating', 'json', 'each over data', 'if else chain', 'let and data', 'data missing file', 'data bad json', 'import component', 'component props and slot', 'unknown tag suggestion', 'unknown attribute suggestion', 'bars', 'line chart', 'compare', 'clip errors', 'form whatsapp', 'nav brand', 'seo tags', 'expression errors', 'expression syntax error', 'invalid scope identifier', 'lone expression keeps type', 'blank line collapse', 'expression cannot read', 'theme and font'];
for (const name of want) {
  const c = EDGE_CASES.find(e => e.name === name);
  if (!c) throw new Error(`no edge case ${name}`);
  cases.push({ name: `edge ${name}`, files: { ...(c.files || {}), 'index.reel': c.src } });
}
// scene pages: a selection of the lang fixtures (valid pages, a page per 3D node kind, and the common mistakes)
const scenes = ['scene-minimal', 'scene-pinned-length', 'scene-camera-path', 'scene-escapes', 'scene-snap-child', 'mesh-all-attributes', 'mesh-scatter-sphere', 'mesh-lathe-points', 'mesh-custom-points-faces', 'mesh-children-keys', 'group-with-meshes', 'lamp-types', 'particles-dust', 'ground-mirror', 'key-camera-in-scene', 'nodes-in-each', 'nodes-in-if-else', 'nodes-in-component-slot', 'modeler-line-object', 'modeler-line-no-object', 'modeler-line-inside-script-untouched', 'modeler-tag-node-in-scene', 'modeler-tag-model-outside', 'error-mesh-outside-scene', 'error-key-outside-node', 'error-scene-needs-alt', 'error-shape-unknown', 'error-vector-two-numbers', 'error-faces-out-of-range', 'error-modeler-no-project', 'error-modeler-bad-grammar'];
for (const name of scenes) {
  const c = SCENE_CASES.find(e => e.name === name);
  if (!c) throw new Error(`no scene case ${name}`);
  cases.push({ name: `scene ${name}`, files: { ...(c.files || {}), 'index.reel': c.src } });
}
for (const t of ['scene-product', 'scene-landscape']) cases.push({ name: `template ${t}`, files: folder(join(reel, 'templates', t)) });
let n = 0;
for (const c of cases) {
  const files = c.files;
  const expected = expect(files);
  const file = `${String(n++).padStart(2, '0')}-${c.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.json`;
  writeFileSync(join(out, file), JSON.stringify({ name: c.name, files, expect: expected }, null, 1) + '\n');
}
console.log(`${cases.length} fixtures in ${out}`);
