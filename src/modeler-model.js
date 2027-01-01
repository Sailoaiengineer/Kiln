// Pure scene-schema helpers shared by modeler.js and its tests. No THREE import.
// Schema: docs/V2-ARCHITECTURE.md, "Yjs documents" (scene:<projectId>).

export const TYPES = ['cube', 'sphere', 'cylinder', 'cone', 'plane', 'torus', 'glb'];
export const presets = {
  Standard: { roughness: 0.5, metalness: 0.1, transmission: 0, opacity: 1 },
  Metal: { roughness: 0.25, metalness: 1, transmission: 0, opacity: 1 },
  Glass: { roughness: 0.05, metalness: 0, transmission: 0.9, opacity: 0.6 },
  Matte: { roughness: 1, metalness: 0, transmission: 0, opacity: 1 },
};
export const TRANSFORM = ['position', 'rotation', 'scale'];
export const MATERIAL = ['roughness', 'metalness', 'opacity', 'transmission'];

const EPS = 1e-4;
const HEX = /^#[0-9a-fA-F]{6}$/;
const r4 = (n) => Math.round(n * 1e4) / 1e4;
const num = (v, d) => (Number.isFinite(v) ? v : d);
const unit = (v, d) => r4(Math.min(1, Math.max(0, num(v, d))));
const vec3 = (v, d) => (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v.map(r4) : [...d]);
const same = (x, y) => {
  if (Array.isArray(x) && Array.isArray(y)) return x.length === y.length && x.every((v, i) => Math.abs(v - y[i]) < EPS);
  if (typeof x === 'number' && typeof y === 'number') return Math.abs(x - y) < EPS;
  return x === y;
};

// Defaults for a valid type (the object's own id is not part of them).
export function defaults(type) {
  return {
    type,
    name: type === 'glb' ? 'Model' : type[0].toUpperCase() + type.slice(1),
    position: [0, 0, 0],
    rotation: type === 'plane' ? [-Math.PI / 2, 0, 0] : [0, 0, 0],
    scale: [1, 1, 1],
    color: '#CBD5E1',
    preset: 'Standard',
    order: 0,
    ...presets.Standard,
  };
}

// Returns a clean schema object, or null when id or type is missing or unknown (remote data is untrusted).
export function normalize(o) {
  if (!o || typeof o.id !== 'string' || !o.id || !TYPES.includes(o.type)) return null;
  const d = defaults(o.type);
  const preset = Object.hasOwn(presets, o.preset) ? o.preset : d.preset;
  const base = presets[preset];
  const s = {
    id: o.id,
    type: o.type,
    name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 80) : d.name,
    position: vec3(o.position, d.position),
    rotation: vec3(o.rotation, d.rotation),
    scale: vec3(o.scale, d.scale),
    color: typeof o.color === 'string' && HEX.test(o.color) ? o.color.toUpperCase() : d.color,
    preset,
    roughness: unit(o.roughness, base.roughness),
    metalness: unit(o.metalness, base.metalness),
    opacity: unit(o.opacity, base.opacity),
    transmission: unit(o.transmission, base.transmission),
    order: num(o.order, 0),
  };
  if (o.type === 'glb' && typeof o.assetId === 'string' && o.assetId) s.assetId = o.assetId;
  return s;
}

// Keys of b whose value differs from a (numbers and arrays within 1e-4). Values are taken from b.
// A field sent live must be committed even when snapping returned it to its start.
export function finalTransform(start, sent, end) {
  return { ...sent, ...diff({ ...start, ...sent }, end) };
}
export const mayDelete = data => !data.locked && !data.lockedBy;

export function diff(a, b) {
  const out = {};
  for (const k of Object.keys(b)) if (!same(a[k], b[k])) out[k] = b[k];
  return out;
}

// Transform keys held back from a remote update during a local drag, minus the keys the local drag changed.
export function heldKeys(buffered = {}, changed = {}) {
  const out = {};
  for (const k of TRANSFORM) if (buffered[k] !== undefined && !(k in changed)) out[k] = buffered[k];
  return out;
}

// Milliseconds to wait before the next throttled send (0 means send now).
export const throttleWait = (last, now, ms) => Math.max(0, ms - (now - last));

// Name for a new object: "Sphere", then "Sphere 2", "Sphere 3"... the first one not taken in the scene.
export function freeName(name, taken) {
  for (let n = 1; ; n++) { const c = n === 1 ? name : `${name} ${n}`; if (!taken.has(c)) return c; }
}

// Name for a duplicate: "Cube" -> "Cube 2", then "Cube 3". An existing trailing number is replaced, not stacked.
export function copyName(name, taken) {
  const base = name.replace(/ \d+$/, '');
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

// Average of the given [x, y, z] points: the pivot of a group transform. Empty list gives null.
export function selectionCentre(points) {
  if (!points.length) return null;
  const c = [0, 0, 0];
  for (const p of points) for (let i = 0; i < 3; i++) c[i] += p[i];
  return c.map((v) => v / points.length);
}

// Y shift that puts the lowest bottom on y = 0. Float noise counts as already on the ground.
export function groundOffset(bottoms) {
  if (!bottoms.length) return 0;
  const d = -Math.min(...bottoms);
  return Math.abs(d) < 1e-6 ? 0 : d;
}

// Snap steps: positive finite numbers kept, anything else means snap off for that channel.
export const SNAP_DEFAULTS = { translate: 0.25, rotateDeg: 15, scale: 0.1 };
const step = (v) => (Number.isFinite(v) && v > 0 ? v : null);
export function normalizeSnap(cfg = {}) {
  return { translate: step(cfg.translate), rotateDeg: step(cfg.rotateDeg), scale: step(cfg.scale) };
}
export const snapOn = (cfg) => Object.values(cfg).some((v) => v != null);
// Ctrl held while dragging inverts snapping: a snapping channel goes free, a free one snaps to its default step.
export function effectiveSnap(cfg, invert) {
  if (!invert) return cfg;
  const out = {};
  for (const k of Object.keys(SNAP_DEFAULTS)) out[k] = cfg[k] == null ? SNAP_DEFAULTS[k] : null;
  return out;
}

// Camera offset from the orbit target for a named view at distance dist. Null for an unknown view.
const VIEW_DIRS = { front: [0, 0, 1], right: [1, 0, 0], top: [0, 1, 0.001], persp: [4.5, 3.5, 5.5] };
export const VIEWS = Object.keys(VIEW_DIRS);
export function viewOffset(view, dist) {
  if (!Object.hasOwn(VIEW_DIRS, view)) return null;
  const d = VIEW_DIRS[view];
  const l = Math.hypot(...d);
  return d.map((v) => (v / l) * dist);
}

// Distance at which a sphere of this radius fills a vertical field of view, with a margin.
export const frameDistance = (radius, fovDeg) => (1.2 * radius) / Math.sin((fovDeg * Math.PI) / 360);

// Frees the GPU side of a three.js subtree: geometries, materials and the textures (maps) on them,
// which material.dispose() leaves behind. Works on anything with traverse(), so it is testable without WebGL.
export function disposeTree(o) {
  o?.traverse?.((c) => {
    c.geometry?.dispose?.();
    if (!c.material) return;
    for (const mt of [c.material].flat()) {
      for (const v of Object.values(mt)) if (v?.isTexture) v.dispose();
      mt.dispose?.();
    }
  });
}
