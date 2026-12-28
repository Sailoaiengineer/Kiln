// Model files: <name>.model.js, <name>.model.py and <name>.model.reel. Each builds a 3D object that Run shows in an orbit
// viewer and saves to the asset library as <name>. JS and Reel models run in the sandboxed preview frame (the page below),
// never in Kiln's page, and a JS model's own code runs in a worker there; Python runs in the run sandbox and prints its node
// specs on one marked line.
import { readFileSync } from 'node:fs';

const MODEL_RE = /\.model\.(js|py|reel)$/i;
export const modelKind = (path) => {
  const m = MODEL_RE.exec(path);
  return m ? { js: 'js', py: 'py', reel: 'reel' }[m[1].toLowerCase()] : null;
};
export const modelName = (path) => path.replace(/\.model\.(js|py|reel)$/i, '').split('/').pop();

export const MODEL_MARK = '@@kiln3d ';
// The specs of the last marked line of a run's output, or null. Python's kiln3d.export() prints it.
export function specsFromOutput(text) {
  const line = String(text).split('\n').filter((l) => l.startsWith(MODEL_MARK)).pop();
  if (!line) return null;
  try {
    const specs = JSON.parse(line.slice(MODEL_MARK.length));
    return Array.isArray(specs) && specs.every((s) => s && typeof s === 'object' && typeof s.node === 'string') ? specs : null;
  } catch {
    return null;
  }
}

// The library a Python model imports. It goes into the run workspace under .kiln, next to the project's own files.
export const KILN3D_PATH = '.kiln/kiln3d.py';
export const KILN3D_SOURCE = readFileSync(new URL('./kiln3d.py', import.meta.url), 'utf8');

// A .model.reel file holds 3D nodes, with or without a <scene>. Without one, it is wrapped in a page and a scene on the same
// lines, so compile errors keep their line numbers.
export function reelModelSource(src) {
  return /<scene[\s>]/i.test(src) ? src : `<reel title="3D model"><scene alt="3D model">${src}</scene></reel>`;
}

// A JS model's own code runs in a Web Worker the viewer page starts, never in the page's thread: a frame that shares the
// tab's thread cannot be interrupted, but a worker can be terminated. The page stops it after MODEL_SECONDS.
export const MODEL_SECONDS = 10;

// The worker's source. It imports the model, calls its default function and answers once: { json } (an Object3D's
// toJSON, rebuilt in the page), { specs }, or { error, line }. Before that it may send console lines ({ log, args }).
// Kept as a function so tests can run this exact source.
export function modelWorker() {
  // The model's own line, from the blob it was loaded from (its text is the file, so the line matches the file).
  const lineOf = (err, url) => {
    const s = String(err?.stack ?? ''), i = s.indexOf(url + ':');
    return i < 0 ? null : parseInt(s.slice(i + url.length + 1), 10);
  };
  // The model's console goes to the page, whose console Kiln shows. Capped, so a logging loop cannot flood the tab.
  let logs = 0;
  const text = (v) => { try { return typeof v === 'string' ? v : v instanceof Error ? String(v.stack ?? v) : JSON.stringify(v) ?? String(v); } catch { return String(v); } };
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    console[level] = (...args) => { if (++logs <= 500) postMessage({ log: level, args: args.map((v) => text(v).slice(0, 2048)) }); };
  }
  self.onmessage = async ({ data: { code, three } }) => {
    // Workers have no import map, so the model's own 'three' import is pointed at the page's three (same line, same file).
    const src = code.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])three\2/g, (m, a, q) => a + q + three + q);
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    try {
      let mod;
      try { mod = await import(url); } finally { URL.revokeObjectURL(url); }
      if (typeof mod.default !== 'function') throw new Error('The model must export a default function');
      const out = await mod.default();
      // toJSON saves each object's matrix, which three only works out from position, rotation and scale when it draws.
      if (out?.isObject3D) return postMessage({ json: (out.updateMatrixWorld(true), out.toJSON()) });
      if (Array.isArray(out) || out?.node) return postMessage({ specs: Array.isArray(out) ? out : [out] });
      throw new Error('The default function must return a THREE.Object3D or an array of node specs');
    } catch (err) {
      postMessage({ error: String(err?.message ?? err), line: lineOf(err, url) });
    }
  };
}

// Runs one model in a fresh worker and resolves with its answer. The worker is terminated when it answers, fails, or
// takes longer than `seconds`, so an endless loop in the model stops there and the page stays usable.
export function buildInWorker(workerUrl, code, three, seconds) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, { type: 'module' });
    const end = (settle, value) => { clearTimeout(timer); worker.terminate(); settle(value); };
    const timer = setTimeout(() => end(reject, new Error(`The model took longer than ${seconds} seconds to build and was stopped`)), seconds * 1000);
    worker.onmessage = ({ data }) => {
      if (['log', 'info', 'warn', 'error', 'debug'].includes(data?.log)) return console[data.log](...data.args);
      if (data?.error === undefined) end(resolve, data); else end(reject, Object.assign(new Error(data.error), { line: data.line }));
    };
    worker.onerror = (e) => { e.preventDefault?.(); end(reject, new Error(e.message || 'The model could not start')); };
    worker.postMessage({ code, three });
  });
}

// The page the preview serves at __model/. Kiln posts the model to it ({ kilnModel: 1, op: 'build', req, ... }) once it
// says ready, and it answers with the GLB ('glb') or an error with a line. Only the parent window is listened to.
// Scripts are inline, so the page needs no fetch: the model's own code arrives as text and runs in a blob worker.
export const MODEL_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>3D model</title>
<style>html,body{margin:0;height:100%;background:#0B1120;overflow:hidden}canvas{display:block;width:100%;height:100%}</style>
</head><body>
<script type="module">
import { buildNodes, mountViewer, exportGLB } from 'kiln-model';
import { ObjectLoader } from 'three';
const MAX_BYTES = ${20 * 1024 * 1024};
const post = (m, transfer = []) => parent.postMessage({ kilnModel: 1, ...m }, '*', transfer);
const canvas = document.body.appendChild(document.createElement('canvas'));
const workerUrl = URL.createObjectURL(new Blob([${JSON.stringify(`(${modelWorker})()`)}], { type: 'text/javascript' }));
let viewer = null;

${buildInWorker}

async function build(d) {
  if (d.kind === 'specs') return buildNodes(d.specs);
  if (d.kind === 'reel') { const root = document.createElement('div'); root.innerHTML = d.html; return buildNodes(root); }
  const out = await buildInWorker(workerUrl, d.code, import.meta.resolve('three'), ${MODEL_SECONDS});
  if (out.specs) return buildNodes(out.specs);
  return { object: await new ObjectLoader().parseAsync(out.json) };
}

addEventListener('message', async (e) => {
  const d = e.data;
  if (e.source !== parent || !d || d.kilnModel !== 1 || d.op !== 'build') return;
  viewer?.dispose?.(); viewer = null;
  try {
    const built = await build(d);
    viewer = mountViewer(canvas, built.object);
    const buffer = await exportGLB(built.object);
    if (buffer.byteLength > MAX_BYTES) throw new Error('The model is larger than the 20 MB limit');
    post({ op: 'glb', req: d.req, buffer }, [buffer]);
  } catch (err) {
    post({ op: 'error', req: d.req, message: String(err?.message ?? err), line: Number.isInteger(err?.line) ? err.line : null });
  }
});
post({ op: 'ready' });
</script>
</body></html>`;
