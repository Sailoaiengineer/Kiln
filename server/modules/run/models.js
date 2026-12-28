// Model files: <name>.model.js, <name>.model.py and <name>.model.reel. Each builds a 3D object that Run shows in an orbit
// viewer and saves to the asset library as <name>. JS and Reel models run in the sandboxed preview frame (the page below),
// never in Kiln's page; Python runs in the run sandbox and prints its node specs on one marked line.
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

// The page the preview serves at __model/. Kiln posts the model to it ({ kilnModel: 1, op: 'build', req, ... }) once it
// says ready, and it answers with the GLB ('glb') or an error with a line. Only the parent window is listened to.
// Scripts are inline, so the page needs no fetch: the model's own code arrives as text and runs as a blob module.
export const MODEL_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>3D model</title>
<style>html,body{margin:0;height:100%;background:#0B1120;overflow:hidden}canvas{display:block;width:100%;height:100%}</style>
</head><body>
<script type="module">
import { buildNodes, mountViewer, exportGLB } from 'kiln-model';
const MAX_BYTES = ${20 * 1024 * 1024};
const post = (m, transfer = []) => parent.postMessage({ kilnModel: 1, ...m }, '*', transfer);
const canvas = document.body.appendChild(document.createElement('canvas'));
let viewer = null;

// The model's own line, from the blob it was loaded from (its text is the file, so the line matches the file).
const lineOf = (err) => { const m = /blob:[^\\s)]*?:(\\d+):\\d+/.exec(String(err?.stack ?? '')); return m ? Number(m[1]) : null; };

async function build(d) {
  if (d.kind === 'specs') return buildNodes(d.specs);
  if (d.kind === 'reel') { const root = document.createElement('div'); root.innerHTML = d.html; return buildNodes(root); }
  const url = URL.createObjectURL(new Blob([d.code], { type: 'text/javascript' }));
  let mod;
  try { mod = await import(url); } finally { URL.revokeObjectURL(url); }
  if (typeof mod.default !== 'function') throw new Error('The model must export a default function');
  const out = await mod.default();
  if (out?.isObject3D) return { object: out };
  if (Array.isArray(out) || out?.node) return buildNodes(Array.isArray(out) ? out : [out]);
  throw new Error('The default function must return a THREE.Object3D or an array of node specs');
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
    post({ op: 'error', req: d.req, message: String(err?.message ?? err), line: lineOf(err) });
  }
});
post({ op: 'ready' });
</script>
</body></html>`;
