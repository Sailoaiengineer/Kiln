import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { defaults, normalize, diff, presets, heldKeys, throttleWait, TRANSFORM, MATERIAL } from './modeler-model.js';

export { presets } from './modeler-model.js';

const ACCENT = 0xF97316;
const LIVE_MS = 50;
const geos = {
  cube: () => new THREE.BoxGeometry(1, 1, 1),
  sphere: () => new THREE.SphereGeometry(0.6, 48, 32),
  cylinder: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 48),
  cone: () => new THREE.ConeGeometry(0.55, 1.1, 48),
  plane: () => new THREE.PlaneGeometry(2, 2),
  torus: () => new THREE.TorusGeometry(0.5, 0.18, 24, 64),
};
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
const meta = (m) => ({ id: m?.userData.id ?? null, lockedBy: m?.userData.lockedBy ?? null });
const _p = new THREE.Vector3();

// Local edits fire onLocalChange/onLocalAdd/onLocalRemove; remote edits (addObject, updateObject, removeObject) never do.
export function createModeler(host, { onChange, onSelect, onLocalChange, onLocalAdd, onLocalRemove, onFrame, onDragStart, onDragEnd } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0B1120);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
  camera.position.set(4.5, 3.5, 5.5);

  const grid = new THREE.GridHelper(20, 20, 0x334155, 0x1E293B);
  scene.add(grid);
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(4, 8, 3); sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
  scene.add(sun, new THREE.HemisphereLight(0xcbd5e1, 0x0B1120, 0.6));
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.ShadowMaterial({ opacity: 0.25 }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.userData.helper = true;
  scene.add(ground);

  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = true; orbit.target.set(0, 0.5, 0);
  const gizmo = new TransformControls(camera, renderer.domElement);
  gizmo.addEventListener('dragging-changed', (e) => {
    orbit.enabled = !e.value;
    if (e.value) beginDrag(); else { endDrag(); onChange?.(); }
  });
  gizmo.addEventListener('objectChange', () => { if (drag) live(); onSelect?.(selected, meta(selected)); });
  const gizmoHelper = gizmo.getHelper();
  scene.add(gizmoHelper);

  // Axis gizmo in the corner
  const axes = new THREE.AxesHelper(0.8);
  const axScene = new THREE.Scene(); axScene.add(axes);
  const axCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);

  const objects = []; // THREE meshes; the schema id lives in userData.id
  const byId = new Map();
  let selected = null;
  let drag = null; // { id, start, buffered } while the local user drags the gizmo
  let liveAt = 0, liveTimer = 0;
  let frameFns = onFrame ? [onFrame] : []; // replaced, never mutated, so the loop can index it
  let loader = null;
  const warned = new Set();
  let remoteSel = []; // [{ id, helper }] outlines in other users' colours
  const remoteGroup = new THREE.Group(); scene.add(remoteGroup);
  const outline = new THREE.BoxHelper(undefined, ACCENT);
  outline.visible = false; outline.userData.helper = true;
  scene.add(outline);
  let counts = {};

  const resolve = (x) => (typeof x === 'string' ? byId.get(x) ?? null : x ?? null);
  const owner = (o) => { while (o && o.userData.id === undefined) o = o.parent; return o ?? null; };
  const stateOf = (m) => {
    const u = m.userData, mt = m.material;
    return normalize({
      id: u.id, type: u.type, name: m.name, position: m.position.toArray(), rotation: [m.rotation.x, m.rotation.y, m.rotation.z],
      scale: m.scale.toArray(), color: '#' + mt.color.getHexString(), preset: u.preset, roughness: mt.roughness,
      metalness: mt.metalness, opacity: mt.opacity, transmission: mt.transmission, assetId: u.assetId, order: u.order,
    });
  };
  const transformOf = (m) => pick(stateOf(m), TRANSFORM);
  const emit = (m, patch, phase = 'commit') => { if (Object.keys(patch).length) onLocalChange?.(m.userData.id, patch, phase); };
  const nextOrder = () => objects.reduce((mx, m) => Math.max(mx, m.userData.order + 1), 0);

  function apply(m, p) {
    const u = m.userData;
    if (p.position) m.position.fromArray(p.position);
    if (p.rotation) m.rotation.fromArray(p.rotation);
    if (p.scale) m.scale.fromArray(p.scale);
    if (p.name !== undefined) m.name = p.name;
    if (p.color !== undefined) m.material.color.set(p.color);
    if (p.preset !== undefined) u.preset = p.preset;
    for (const k of MATERIAL) if (p[k] !== undefined) m.material[k] = p[k];
    if (p.transmission !== undefined || p.preset !== undefined) m.material.needsUpdate = true;
    if (p.order !== undefined) u.order = p.order;
    if (p.assetId !== undefined && p.assetId !== u.assetId) { u.assetId = p.assetId; dropModel(m); requestAsset(m); }
  }

  // glb objects: a wireframe placeholder until the loader resolves; the model is fitted into the unit box.
  function fit(model) {
    const box = new THREE.Box3().setFromObject(model);
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const k = 1 / (Math.max(size.x, size.y, size.z) || 1);
    model.scale.setScalar(k);
    model.position.copy(box.getCenter(new THREE.Vector3()).multiplyScalar(-k));
  }
  function requestAsset(m) {
    const id = m.userData.assetId;
    if (!loader || m.userData.type !== 'glb' || !id || m.userData.loading || m.userData.model) return;
    m.userData.loading = true;
    Promise.resolve().then(() => loader(id)).then((model) => {
      m.userData.loading = false;
      if (byId.get(m.userData.id) !== m) return disposeTree(model);
      if (m.userData.assetId !== id) { disposeTree(model); return requestAsset(m); }
      fit(model); m.add(model); m.userData.model = model; m.material.visible = false;
    }, (err) => {
      m.userData.loading = false;
      if (!warned.has(id)) { warned.add(id); console.warn(`[modeler] asset ${id} failed to load, keeping placeholder`, err); }
    });
  }
  function dropModel(m) {
    if (m.userData.model) { m.remove(m.userData.model); disposeTree(m.userData.model); m.userData.model = null; }
    m.material.visible = true;
  }
  function disposeTree(o) {
    o.traverse((c) => {
      c.geometry?.dispose();
      if (c.material) [c.material].flat().forEach((mt) => mt.dispose());
    });
  }

  function build(s) {
    const isGlb = s.type === 'glb';
    const mat = new THREE.MeshPhysicalMaterial({ transparent: true, wireframe: isGlb });
    const m = new THREE.Mesh(geos[isGlb ? 'cube' : s.type](), mat);
    m.castShadow = true;
    m.name = s.name;
    m.userData = { id: s.id, type: s.type, preset: s.preset, assetId: s.assetId, order: s.order, visible: true, locked: false, lockedBy: null, model: null, loading: false };
    apply(m, s);
    scene.add(m); objects.push(m); byId.set(s.id, m);
    requestAsset(m);
    return m;
  }

  // Local: user adds a primitive (or a glb with assetId) and it is selected.
  function add(type, color = '#CBD5E1', pos, assetId) {
    const n = objects.length;
    const at = pos ? [pos.x, pos.y, pos.z] : [(n % 3) * 1.6 - 1.6, type === 'plane' ? 0.01 : 0.6, Math.floor(n / 3) * -1.6];
    const base = defaults(type);
    const count = (counts[type] || 0) + 1;
    const s = normalize({ ...base, id: crypto.randomUUID(), name: count > 1 ? `${base.name} ${count}` : base.name, color, position: at, order: nextOrder(), assetId });
    if (!s) throw new Error(`modeler: unknown type ${type}`);
    counts[type] = count;
    const m = build(s);
    select(m); onChange?.(); onLocalAdd?.(stateOf(m));
    return m;
  }

  // Shared by local and remote removal. Cancels a drag on it and detaches the gizmo.
  function removeMesh(m) {
    const id = m.userData.id;
    if (drag?.id === id) { drag = null; clearTimeout(liveTimer); liveTimer = 0; onDragEnd?.(id); }
    if (m === selected) select(null);
    scene.remove(m); objects.splice(objects.indexOf(m), 1); byId.delete(id);
    disposeTree(m);
    return id;
  }

  function select(x) {
    const obj = resolve(x);
    selected = obj;
    if (obj && !obj.userData.locked && !obj.userData.lockedBy) gizmo.attach(obj); else gizmo.detach();
    outline.visible = !!obj;
    if (obj) outline.setFromObject(obj);
    onSelect?.(obj, meta(obj));
  }

  function remove(obj = selected) {
    const m = resolve(obj);
    if (!m) return;
    const id = removeMesh(m);
    if (selected) select(null);
    onLocalRemove?.(id); onChange?.();
  }

  // Click to select
  const ray = new THREE.Raycaster(); const ptr = new THREE.Vector2(); let down;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || gizmo.dragging) return;
    const r = renderer.domElement.getBoundingClientRect();
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const hit = ray.intersectObjects(objects.filter((o) => o.visible))[0];
    select(hit ? owner(hit.object) : null);
  });

  // Gizmo drag: 'live' while dragging (throttled, trailing edge sent), 'commit' on release.
  function beginDrag() {
    if (!selected) return;
    drag = { id: selected.userData.id, start: transformOf(selected), buffered: null };
    onDragStart?.(drag.id);
  }
  function sendLive() {
    liveTimer = 0; liveAt = performance.now();
    const m = drag && byId.get(drag.id);
    if (m) emit(m, diff(drag.start, transformOf(m)), 'live');
  }
  function live() {
    const wait = throttleWait(liveAt, performance.now(), LIVE_MS);
    if (wait <= 0) sendLive(); else liveTimer ||= setTimeout(sendLive, wait);
  }
  function endDrag() {
    clearTimeout(liveTimer); liveTimer = 0;
    const d = drag; drag = null;
    if (!d) return;
    const m = byId.get(d.id);
    if (m) {
      const changed = diff(d.start, transformOf(m));
      emit(m, changed);
      // remote transform kept back during the drag, applied now for the keys the local user did not move
      apply(m, heldKeys(d.buffered ?? {}, changed));
    }
    onDragEnd?.(d.id);
  }
  // Cancels a local drag (object locked by someone else): gizmo detached, pre-drag transform restored and committed.
  function abortDrag() {
    clearTimeout(liveTimer); liveTimer = 0;
    const d = drag; drag = null;
    if (!d) return;
    gizmo.detach();
    const m = byId.get(d.id);
    if (m) {
      const restored = { ...d.start, ...(d.buffered ?? {}) };
      apply(m, restored);
      emit(m, pick(stateOf(m), TRANSFORM));
    }
    onDragEnd?.(d.id);
  }

  function resize() {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + 'px'; renderer.domElement.style.height = h + 'px';
    camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize); ro.observe(host);

  let running = true;
  renderer.setAnimationLoop(() => {
    if (!running || !host.clientWidth) return;
    orbit.update();
    if (selected) outline.setFromObject(selected);
    for (const r of remoteSel) {
      const m = byId.get(r.id);
      r.helper.visible = !!m && m.visible;
      if (m) r.helper.setFromObject(m);
    }
    renderer.setViewport(0, 0, host.clientWidth, host.clientHeight);
    renderer.setScissorTest(false);
    renderer.render(scene, camera);
    // corner axes
    const s = 72;
    axCam.position.copy(camera.position).sub(orbit.target).setLength(3);
    axCam.lookAt(0, 0, 0);
    renderer.autoClear = false;
    renderer.setScissorTest(true);
    renderer.setScissor(host.clientWidth - s - 8, 8, s, s);
    renderer.setViewport(host.clientWidth - s - 8, 8, s, s);
    renderer.clearDepth();
    renderer.render(axScene, axCam);
    renderer.autoClear = true;
    for (let i = 0; i < frameFns.length; i++) frameFns[i]();
  });
  // Per-frame subscribers (after render). Returns the unsubscribe function.
  function addFrameListener(fn) {
    frameFns = [...frameFns, fn];
    return () => { frameFns = frameFns.filter((f) => f !== fn); };
  }

  async function exportGlb(objs = objects) {
    const group = new THREE.Group();
    objs.forEach((o) => {
      if (o.userData.type !== 'glb') { group.add(o.clone()); return; }
      // glb placeholder is not exported; only the loaded model is
      const h = new THREE.Group();
      h.position.copy(o.position); h.quaternion.copy(o.quaternion); h.scale.copy(o.scale);
      if (o.userData.model) h.add(o.userData.model.clone());
      group.add(h);
    });
    return new GLTFExporter().parseAsync(group, { binary: true });
  }

  // Thumbnail of the current scene objects as a data URL
  function thumbnail() {
    const vis = [outline.visible, gizmoHelper.visible, grid.visible, remoteGroup.visible];
    outline.visible = gizmoHelper.visible = grid.visible = remoteGroup.visible = false;
    const w = 160, h = 120;
    renderer.setScissorTest(false);
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    [outline.visible, gizmoHelper.visible, grid.visible, remoteGroup.visible] = vis;
    resize();
    return url;
  }

  // Schema objects sorted by order. Also what main.js keeps for undo history.
  const getObject = (id) => (byId.has(id) ? stateOf(byId.get(id)) : null);
  const getObjects = () => objects.map((m) => stateOf(m)).sort((a, b) => a.order - b.order);

  // Replaces the scene with a list (undo/redo, asset load). Accepts schema objects and legacy { p, r, s } entries.
  // Emits local add/change/remove for the differences. Duplicate or missing ids get fresh ids.
  function restore(list) {
    const seen = new Set();
    list.forEach((d, i) => {
      const x = { ...d, position: d.position ?? d.p, rotation: d.rotation ?? d.r, scale: d.scale ?? d.s, order: i };
      if (!x.id || seen.has(x.id)) x.id = crypto.randomUUID();
      seen.add(x.id);
      const s = normalize(x);
      if (!s) return;
      const m = byId.get(s.id);
      if (!m) { build(s); onLocalAdd?.(s); return; }
      const before = stateOf(m);
      apply(m, s);
      emit(m, diff(before, s));
    });
    for (const m of objects.slice()) if (!seen.has(m.userData.id)) onLocalRemove?.(removeMesh(m));
    select(null);
  }

  // Local setters (each one fires onLocalChange)
  function commit(o) { emit(o, pick(stateOf(o), ['name', ...TRANSFORM])); }
  function setPreset(o, p) {
    if (!Object.hasOwn(presets, p)) return;
    Object.assign(o.material, presets[p]); o.userData.preset = p; o.material.needsUpdate = true;
    onSelect?.(o, meta(o)); emit(o, pick(stateOf(o), ['preset', ...MATERIAL])); onChange?.();
  }
  function setColor(o, c) { o.material.color.set(c); emit(o, { color: stateOf(o).color }); onChange?.(); }
  function setMat(o, k, v) { o.material[k] = v; if (MATERIAL.includes(k)) emit(o, pick(stateOf(o), [k])); }

  // Remote API: applies remote state without firing local callbacks
  function addObject(obj) {
    const s = normalize(obj);
    if (!s) return null;
    if (byId.has(s.id)) updateObject(s.id, s); else build(s);
    return getObject(s.id);
  }
  function updateObject(id, patch) {
    const m = byId.get(id); if (!m) return;
    const cur = stateOf(m);
    const changed = diff(cur, normalize({ ...cur, ...patch, id, type: cur.type }));
    if (!Object.keys(changed).length) return;
    if (drag?.id === id) {
      const held = {};
      for (const k of TRANSFORM) if (k in changed) { held[k] = changed[k]; delete changed[k]; }
      drag.buffered = { ...drag.buffered, ...held };
    }
    apply(m, changed);
  }
  function removeObject(id) { const m = byId.get(id); if (m) removeMesh(m); }

  // Remote selection outlines: one BoxHelper per (user, id), in that user's colour. Rebuilt on each call.
  function setRemoteSelections(map) {
    for (const r of remoteSel) { remoteGroup.remove(r.helper); r.helper.geometry.dispose(); r.helper.material.dispose(); }
    remoteSel = [];
    for (const { ids, color } of map.values()) {
      for (const id of ids) {
        const helper = new THREE.BoxHelper(undefined, color);
        helper.userData.helper = true; helper.visible = false;
        remoteGroup.add(helper); remoteSel.push({ id, helper });
      }
    }
  }

  // Remote lock: user is the other editor ({ id, name, color }) or null. Locked objects cannot be attached.
  function setLockedBy(id, user) {
    const m = byId.get(id); if (!m) return;
    m.userData.lockedBy = user ?? null;
    if (m !== selected) return;
    if (m.userData.lockedBy) { if (drag?.id === id) abortDrag(); gizmo.detach(); }
    else if (!m.userData.locked) gizmo.attach(m);
    onSelect?.(m, meta(m));
  }

  // Screen position of an object's centre in host CSS pixels; visible when in front of the camera and inside the view.
  function projectToScreen(id) {
    const m = byId.get(id);
    if (!m) return { x: 0, y: 0, visible: false };
    _p.copy(m.position).project(camera);
    const w = host.clientWidth, h = host.clientHeight;
    const visible = m.visible && _p.z >= -1 && _p.z <= 1 && Math.abs(_p.x) <= 1 && Math.abs(_p.y) <= 1;
    return { x: ((_p.x + 1) / 2) * w, y: ((1 - _p.y) / 2) * h, visible };
  }

  function setAssetLoader(fn) { loader = fn; for (const m of objects) requestAsset(m); }

  return {
    add, select, remove, exportGlb, thumbnail, serialize: getObjects, restore, commit,
    addObject, updateObject, removeObject, getObject, getObjects, setRemoteSelections, setLockedBy, projectToScreen, setAssetLoader, addFrameListener,
    get objects() { return objects; }, get selected() { return selected; },
    get selectedId() { return selected?.userData.id ?? null; },
    setMode: (m) => gizmo.setMode(m),
    setSpace: (s) => gizmo.setSpace(s),
    setSnap: (on) => { gizmo.setTranslationSnap(on ? 0.25 : null); gizmo.setRotationSnap(on ? THREE.MathUtils.degToRad(15) : null); gizmo.setScaleSnap(on ? 0.25 : null); },
    setVisible: (o, v) => { o.visible = v; o.userData.visible = v; if (!v && o === selected) select(null); },
    setLocked: (o, v) => { o.userData.locked = v; if (o === selected) select(o); },
    setColor, setPreset, setMat,
    pause: (p) => { running = !p; },
    resize,
  };
}
