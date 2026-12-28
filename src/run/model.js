// 3D model files on the client: names, starter files, the import line, and the parent side of the model viewer (the page
// server/modules/run/models.js serves in the preview frame). The frame's window is the only sender this accepts, with its
// sandbox's opaque origin, and only for the build this client asked for.
export const MODEL_FILE = /\.model\.(js|py|reel)$/i;
export const isModelFile = (path) => MODEL_FILE.test(path);
export const modelName = (path) => path.split('/').pop().replace(MODEL_FILE, '');
export const MODEL_MAX_BYTES = 20 * 1024 * 1024; // the server's asset limit

const STARTERS = {
  js: `// A 3D model. Return a THREE.Object3D, or an array of node specs. Run shows it and saves it to the asset library.
import * as THREE from 'three';

export default function () {
  const group = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.8, 48, 32), new THREE.MeshStandardMaterial({ color: '#F97316', roughness: 0.4 }));
  body.position.y = 0.8;
  group.add(body);
  return group;
}
`,
  py: `# A 3D model built with kiln3d. Run shows it and saves it to the asset library.
import kiln3d as k

scene = k.Scene()
scene.add(k.Mesh('sphere', material='gloss', color='#F97316', pos=(0, 0.8, 0), size=0.8))
scene.export()
`,
  reel: `<mesh shape="sphere" material="gloss" color="#F97316" pos="0 0.8 0" size="0.8"/>
`,
};
export const starterFor = (path) => STARTERS[path.match(MODEL_FILE)[1].toLowerCase()];

// `import from modeler (project) (object)`. The object is left out when the project has one saved model.
export function importLine(project, models, name) {
  const part = (s) => (/[()"]/.test(s) ? `"${s}"` : `(${s})`);
  return `import from modeler ${part(project)}${models.length === 1 ? '' : ` ${part(name)}`}`;
}

// The message that starts a build in the viewer. The code, specs or page go as data; the viewer runs nothing else.
export const buildMessage = (req, { kind, code, specs, html }) => ({ kilnModel: 1, op: 'build', req, kind, code, specs, html });

// A message from the viewer frame: its window, its opaque origin, and the kilnModel marker.
export const isFrameReply = (e, frameWindow) => !!frameWindow && e.source === frameWindow && e.origin === 'null' && e.data?.kilnModel === 1;

// Sends a model to the viewer frame and reports the GLB or the error. Returns cancel(). Nothing is reported after cancel
// or the first answer. frameWindow() gives the frame's current window; it is read at each message, so a reload is followed.
export function runBuild({ frameWindow, model, onGlb, onError, timeoutMs = 60000 }) {
  const req = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  let started = false, done = false, timer = null;
  const end = () => { done = true; clearTimeout(timer); removeEventListener('message', onMessage); };
  const fail = (message, line = null) => { if (done) return; end(); onError(message, line); };
  function onMessage(e) {
    if (done || !isFrameReply(e, frameWindow())) return;
    const d = e.data;
    if (d.op === 'ready') {
      if (!started) { started = true; frameWindow().postMessage(buildMessage(req, model), '*'); }
      return;
    }
    if (d.req !== req) return;
    if (d.op === 'glb') {
      const n = d.buffer?.byteLength ?? 0;
      if (!(d.buffer instanceof ArrayBuffer) || n === 0 || n > MODEL_MAX_BYTES) return fail('The model is empty or larger than the 20 MB limit');
      end();
      onGlb(d.buffer);
    } else if (d.op === 'error') {
      fail(String(d.message ?? 'The model failed').slice(0, 1000), Number.isInteger(d.line) ? d.line : null);
    }
  }
  addEventListener('message', onMessage);
  timer = setTimeout(() => fail('The model did not finish within 60 seconds'), timeoutMs);
  return () => { if (!done) end(); };
}
