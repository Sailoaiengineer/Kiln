// Binds the scene Y.Doc (doc.getMap('objects')) to a modeler. No DOM, no THREE.
// Remote changes reach the modeler through addObject / updateObject / removeObject
// (which must not echo). Local edits come back in through the handlers returned here.
// opts.onRemote() runs after changes that came from elsewhere, undo and redo included, so the UI can redraw.
import * as Y from 'yjs';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every(finite);
const unit = (v) => Math.min(1, Math.max(0, v));
const copy = (v) => (Array.isArray(v) ? v.slice() : v);
const same = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]));

// Schema keys from docs/V2-ARCHITECTURE.md. Invalid local values are dropped, not coerced.
const CHECK = {
  type: (v) => ['cube', 'sphere', 'cylinder', 'cone', 'plane', 'torus', 'glb'].includes(v),
  name: (v) => typeof v === 'string',
  position: isVec3,
  rotation: isVec3,
  scale: isVec3,
  color: (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v),
  preset: (v) => ['Standard', 'Metal', 'Glass', 'Matte'].includes(v),
  roughness: finite,
  metalness: finite,
  opacity: finite,
  transmission: finite,
  assetId: (v) => typeof v === 'string',
  order: finite,
};
const UNIT_KEYS = new Set(['roughness', 'metalness', 'opacity', 'transmission']);

function cleanFields(src) {
  const out = {};
  for (const k of Object.keys(CHECK)) {
    const v = src?.[k];
    if (v !== undefined && CHECK[k](v)) out[k] = UNIT_KEYS.has(k) ? unit(v) : copy(v);
  }
  return out;
}

const readObj = (id, ym) => {
  const o = { id };
  for (const [k, v] of ym.entries()) o[k] = copy(v);
  return o;
};

export function bindScene(doc, modeler, opts = {}) {
  const objects = doc.getMap('objects');
  const LOCAL = {}; // origin of this binding's writes; observers skip it (the modeler already has the change)
  let dragging = false;
  let destroyed = false;

  const put = (obj) => {
    const f = cleanFields(obj);
    if (typeof obj?.id === 'string' && obj.id && f.type) objects.set(obj.id, new Y.Map(Object.entries(f)));
  };

  // Seed before the observer and the undo manager exist, so the seed is not an undo step.
  if (objects.size === 0 && opts.seed?.length) doc.transact(() => opts.seed.forEach((o, i) => put({ order: i, ...o })), LOCAL);

  [...objects.entries()]
    .map(([id, ym]) => readObj(id, ym))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .forEach((o) => modeler.addObject(o));

  const onRemote = (events, tr) => {
    if (destroyed || tr.origin === LOCAL) return;
    applyRemote(events);
    opts.onRemote?.();
  };
  const applyRemote = (events) => {
    for (const ev of events) {
      if (ev.target === objects) {
        for (const [id, ch] of ev.keys) {
          if (ch.action === 'delete') modeler.removeObject(id);
          else {
            if (ch.action === 'update') modeler.removeObject(id);
            modeler.addObject(readObj(id, objects.get(id)));
          }
        }
      } else {
        const patch = {};
        for (const k of ev.keysChanged) patch[k] = copy(ev.target.get(k));
        modeler.updateObject(ev.path[0], patch);
      }
    }
  };
  objects.observeDeep(onRemote);

  // Undo only tracks LOCAL writes. captureTimeout 0 would never merge a drag, so merging is
  // controlled by stopCapturing(): each discrete change and each drag starts a new step.
  const um = new Y.UndoManager(objects, { trackedOrigins: new Set([LOCAL]), captureTimeout: Infinity });
  const subs = new Set();
  let last = '';
  const notify = () => {
    const s = { canUndo: um.canUndo(), canRedo: um.canRedo() };
    const key = `${s.canUndo}/${s.canRedo}`;
    if (key === last) return;
    last = key;
    subs.forEach((fn) => fn(s));
  };
  for (const ev of ['stack-item-added', 'stack-item-popped', 'stack-cleared']) um.on(ev, notify);

  // 'live' writes go out immediately; the first one opens a step and 'commit' closes it.
  function onLocalChange(id, patch, phase = 'commit') {
    if (destroyed) return;
    if (phase === 'live') {
      if (!dragging) { um.stopCapturing(); dragging = true; }
    } else if (!dragging) um.stopCapturing();
    const ym = objects.get(id); // removed remotely: ignore, never resurrect
    const f = cleanFields(patch);
    const changed = ym ? Object.keys(f).filter((k) => !same(ym.get(k), f[k])) : [];
    if (changed.length) doc.transact(() => changed.forEach((k) => ym.set(k, f[k])), LOCAL);
    if (phase !== 'live') { dragging = false; um.stopCapturing(); }
  }

  function onLocalAdd(obj) {
    if (destroyed) return;
    um.stopCapturing();
    doc.transact(() => put(obj), LOCAL);
    um.stopCapturing();
  }

  function onLocalRemove(id) {
    if (destroyed || !objects.has(id)) return;
    um.stopCapturing();
    doc.transact(() => objects.delete(id), LOCAL);
    um.stopCapturing();
  }

  const step = (fn) => () => {
    if (destroyed) return;
    dragging = false;
    um.stopCapturing();
    fn();
  };

  return {
    onLocalChange,
    onLocalAdd,
    onLocalRemove,
    undo: step(() => um.undo()),
    redo: step(() => um.redo()),
    canUndo: () => um.canUndo(),
    canRedo: () => um.canRedo(),
    onStackChange(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      objects.unobserveDeep(onRemote);
      um.destroy();
      subs.clear();
    },
  };
}
