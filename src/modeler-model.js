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
