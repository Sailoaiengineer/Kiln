import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  defaults, normalize, diff, finalTransform, mayDelete, presets, heldKeys, throttleWait, copyName, selectionCentre, groundOffset,
  normalizeSnap, snapOn, effectiveSnap, SNAP_DEFAULTS, viewOffset, frameDistance, TRANSFORM, MATERIAL,
} from './modeler-model.js';
import { KEYMAP, actionFor, isMacPlatform } from './modeler-keys.js';

export { presets } from './modeler-model.js';
export { KEYMAP } from './modeler-keys.js';

const ACCENT = 0x0078D4; // --accent: selection outline
const AXIS = { x: '#F14C4C', y: '#73C991', z: '#3794FF', active: '#CCA700' }; // VS Code-like gizmo colours
const LIVE_MS = 50;
const TWEEN_MS = 240;
const FOV = 50;
const HOME = { pos: [4.5, 3.5, 5.5], target: [0, 0.5, 0] };
const LEGACY_SNAP = { translate: 0.25, rotateDeg: 15, scale: 0.25 }; // setSnap(true), as before
const MODES = { 'mode:translate': 'translate', 'mode:rotate': 'rotate', 'mode:scale': 'scale' };
const MAC = isMacPlatform(globalThis.navigator);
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
const canMove = (m) => !m.userData.locked && !m.userData.lockedBy;
const reducedMotion = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const _p = new THREE.Vector3();
const _v = new THREE.Vector3();

// Local edits fire onLocalChange/onLocalAdd/onLocalRemove; remote edits (addObject, updateObject, removeObject) never do.
// Selection: onSelect gets the primary (last picked) object and its meta, as before; onSelectionChange gets all ids.
// onBlocked(ids) reports objects locked by someone else that a drag skipped. canEdit() false: no gizmo, no drag, remove/duplicate/dropToGround do nothing.
export function createModeler(host, {
  onChange, onSelect, onSelectionChange, onLocalChange, onLocalAdd, onLocalRemove, onFrame, onDragStart, onDragEnd,
  onBlocked, onSnapChange, canEdit = () => true,
} = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  host.appendChild(renderer.domElement);
  if (!host.hasAttribute('tabindex')) host.tabIndex = 0; // keys go to the host, so it must be focusable

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1F1F1F); // --bg-app
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  // One of these is the active camera; orbit and gizmo follow it (see useCamera).
  const persp = new THREE.PerspectiveCamera(FOV, 1, 0.1, 200);
  persp.position.set(...HOME.pos);
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
  let camera = persp, aspect = 1, orthoHalf = 4;

  // Grid in muted greys; the X and Z axes sit on it as faint coloured lines.
  const grid = new THREE.GridHelper(20, 20, 0x3C3C3C, 0x2B2B2B);
  const axisLine = (hex, a, b) => {
    const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineBasicMaterial({ color: hex, transparent: true, opacity: 0.45 }));
    l.userData.helper = true; return l;
  };
  grid.add(axisLine(AXIS.x, new THREE.Vector3(-10, 0.001, 0), new THREE.Vector3(10, 0.001, 0)), axisLine(AXIS.z, new THREE.Vector3(0, 0.001, -10), new THREE.Vector3(0, 0.001, 10)));
  scene.add(grid);
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(4, 8, 3); sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
  scene.add(sun, new THREE.HemisphereLight(0xECEBE8, 0x0B0B0C, 0.6));
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.ShadowMaterial({ opacity: 0.25 }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.userData.helper = true;
  scene.add(ground);

  // Camera tween: eased move of camera and orbit target. A user drag cancels it.
  const tw = { on: false, t0: 0, p0: new THREE.Vector3(), p1: new THREE.Vector3(), g0: new THREE.Vector3(), g1: new THREE.Vector3() };
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = true; orbit.target.set(...HOME.target);
  orbit.addEventListener('start', () => { tw.on = false; });

  const gizmo = new TransformControls(camera, renderer.domElement);
  gizmo.addEventListener('dragging-changed', (e) => {
    orbit.enabled = !e.value;
    if (e.value) beginDrag(); else { endDrag(); onChange?.(); }
  });
  gizmo.addEventListener('objectChange', () => { followPivot(); if (drag) live(); onSelect?.(selected, meta(selected)); });
  gizmo.setColors(AXIS.x, AXIS.y, AXIS.z, AXIS.active);
  const gizmoHelper = gizmo.getHelper();
  scene.add(gizmoHelper);
  // Group transforms: the gizmo sits on this pivot and the selected objects follow it (followPivot).
  const pivot = new THREE.Object3D(); scene.add(pivot);
  const pivot0 = new THREE.Vector3(); // pivot position when the group drag started

  // Snap: the gizmo's steps. Ctrl held during a drag inverts them (snapInv), restored on release.
  let snapCfg = normalizeSnap(), snapMemo = { ...SNAP_DEFAULTS }, snapInv = false;
  function applySnap() {
    const e = effectiveSnap(snapCfg, snapInv);
    gizmo.setTranslationSnap(e.translate);
    gizmo.setRotationSnap(e.rotateDeg == null ? null : THREE.MathUtils.degToRad(e.rotateDeg));
    gizmo.setScaleSnap(e.scale);
  }
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (!gizmo.dragging) return;
    const inv = e.ctrlKey || e.metaKey;
    if (inv !== snapInv) { snapInv = inv; applySnap(); }
  }, { capture: true });

  // Axis gizmo in the corner
  const axes = new THREE.AxesHelper(0.8);
  const axCol = axes.geometry.attributes.color; // two vertices per axis: x, y, z
  ['x', 'y', 'z'].forEach((k, i) => { const c = new THREE.Color(AXIS[k]); for (let v = i * 2; v < i * 2 + 2; v++) axCol.setXYZ(v, c.r, c.g, c.b); });
  axCol.needsUpdate = true;
  const axScene = new THREE.Scene(); axScene.add(axes);
  const axCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);

  const objects = []; // THREE meshes; the schema id lives in userData.id
  const byId = new Map();
  let selection = []; // picked meshes in pick order; the last one is the primary
  let selected = null; // primary
  let pivotMode = false; // gizmo is on the pivot (more than one movable object selected)
  // { items: [{ id, m, start, p0, q0, s0, buffered }], primary } while the local user drags the gizmo
  let drag = null;
  let liveAt = 0, liveTimer = 0;
  let frameFns = onFrame ? [onFrame] : []; // replaced, never mutated, so the loop can index it
  let loader = null;
  const warned = new Set();
  let remoteSel = []; // [{ id, helper }] outlines in other users' colours
  const remoteGroup = new THREE.Group(); scene.add(remoteGroup);
  const outline = new THREE.BoxHelper(undefined, ACCENT);
  outline.visible = false; outline.userData.helper = true;
  scene.add(outline);
  const selGroup = new THREE.Group(); scene.add(selGroup);
  let selBoxes = []; // outlines of the selected objects other than the primary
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
  // Several objects as one undo step: each but the last goes out 'live', the last closes the step with 'commit'.
  function emitBatch(list) {
    const todo = list.filter((x) => Object.keys(x.patch).length);
    todo.forEach((x, i) => emit(x.m, x.patch, i < todo.length - 1 ? 'live' : 'commit'));
  }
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

  // Shared by local and remote removal. Takes it out of a running drag and out of the selection.
  function removeMesh(m) {
    const id = m.userData.id;
    const wasSelected = selection.includes(m);
    scene.remove(m); objects.splice(objects.indexOf(m), 1); byId.delete(id);
    if (drag) leave(id);
    if (wasSelected) setSelection(selection.filter((x) => x !== m));
    disposeTree(m);
    return id;
  }

  // Replaces the selection. onSelect gets the primary as before; onSelectionChange gets every id.
  function setSelection(list) {
    selection = [...new Set(list)].filter((m) => m && byId.get(m.userData.id) === m);
    selected = selection.at(-1) ?? null;
    if (!drag) refreshGizmo();
    refreshOutlines();
    onSelect?.(selected, meta(selected));
    onSelectionChange?.(getSelection());
  }
  function select(x) {
    const obj = resolve(x);
    setSelection(obj ? [obj] : []);
  }
  // Gizmo on the one movable object, or on the pivot at the centre of several. Only called when no drag runs.
  // Without edit rights the gizmo is never attached, so no drag can start. Selection itself still works.
  function refreshGizmo() {
    const movers = selection.filter(canMove);
    const edit = movers.length > 0 && canEdit();
    pivotMode = edit && selection.length > 1;
    if (!edit) { gizmo.detach(); return; }
    if (!pivotMode) { gizmo.attach(movers[0]); return; }
    pivot.position.fromArray(selectionCentre(movers.map((m) => m.position.toArray())));
    pivot.quaternion.identity(); pivot.scale.set(1, 1, 1);
    gizmo.attach(pivot);
  }
  function refreshOutlines() {
    for (const b of selBoxes) { selGroup.remove(b); b.geometry.dispose(); b.material.dispose(); }
    selBoxes = [];
    outline.visible = !!selected;
    if (selected) outline.setFromObject(selected);
    for (const m of selection) {
      if (m === selected) continue;
      const b = new THREE.BoxHelper(m, ACCENT);
      b.userData.helper = true; selGroup.add(b); selBoxes.push(b);
    }
  }
  const getSelection = () => selection.map((m) => m.userData.id);
  const selectMany = (ids = []) => setSelection(ids.map(resolve));

  // remove(obj) removes one object; remove() with no argument removes the whole selection. False when nothing was removed or editing is off.
  function remove(obj) {
    if (!canEdit()) return false;
    if (obj === undefined) return removeMany(getSelection()).length > 0;
    const m = resolve(obj);
    if (!m || !mayDelete(m.userData)) return false;
    const id = removeMesh(m);
    onLocalRemove?.(id); onChange?.();
    return true;
  }
  function removeMany(ids) {
    const removed = ids.map((id) => byId.get(id)).filter((m) => m && mayDelete(m.userData)).map(removeMesh);
    for (const id of removed) onLocalRemove?.(id);
    if (removed.length) onChange?.();
    return removed;
  }

  // Click to select. Shift, Ctrl or Cmd click toggles the object in the selection; a plain click replaces it.
  const ray = new THREE.Raycaster(); const ptr = new THREE.Vector2(); let down;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; host.focus({ preventScroll: true }); });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || gizmo.dragging) return;
    const r = renderer.domElement.getBoundingClientRect();
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const hit = ray.intersectObjects(objects.filter((o) => o.visible))[0];
    const obj = hit ? owner(hit.object) : null;
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      if (obj) setSelection(selection.includes(obj) ? selection.filter((x) => x !== obj) : [...selection, obj]);
    } else setSelection(obj ? [obj] : []);
  });

  // Gizmo drag: 'live' while dragging (throttled, trailing edge sent), 'commit' on release.
  // Objects locked by someone else are skipped and reported through onBlocked.
  function beginDrag() {
    if (!canEdit()) return;
    const movers = selection.filter(canMove);
    const blocked = selection.filter((m) => m.userData.lockedBy).map((m) => m.userData.id);
    if (blocked.length) onBlocked?.(blocked);
    if (!movers.length) return;
    pivot0.copy(pivot.position);
    const items = movers.map((m) => ({
      id: m.userData.id, m, start: transformOf(m), p0: m.position.clone(), q0: m.quaternion.clone(), s0: m.scale.clone(), buffered: null,
    }));
    drag = { items, primary: movers.at(-1).userData.id };
    onDragStart?.(drag.primary);
  }
  // Group drag: each member keeps its offset from the pivot, so the pivot's move, turn and scale apply to all.
  function followPivot() {
    if (!drag || !pivotMode) return;
    for (const d of drag.items) {
      d.m.position.copy(_v.subVectors(d.p0, pivot0).multiply(pivot.scale).applyQuaternion(pivot.quaternion).add(pivot.position));
      d.m.quaternion.multiplyQuaternions(pivot.quaternion, d.q0);
      d.m.scale.multiplyVectors(d.s0, pivot.scale);
    }
  }
  function sendLive() {
    liveTimer = 0; liveAt = performance.now();
    if (drag) for (const d of drag.items) {
      const patch = diff(d.start, transformOf(d.m));
      d.sent = { ...d.sent, ...patch };
      emit(d.m, patch, 'live');
    }
  }
  function live() {
    const wait = throttleWait(liveAt, performance.now(), LIVE_MS);
    if (wait <= 0) sendLive(); else liveTimer ||= setTimeout(sendLive, wait);
  }
  function endDrag() {
    clearTimeout(liveTimer); liveTimer = 0;
    const d = drag; drag = null;
    if (!d) return;
    if (snapInv) { snapInv = false; applySnap(); }
    const done = d.items.map((it) => ({ it, changed: finalTransform(it.start, it.sent, transformOf(it.m)) }));
    emitBatch(done.map(({ it, changed }) => ({ m: it.m, patch: changed })));
    // remote transform kept back during the drag, applied now for the keys the local user did not move
    for (const { it, changed } of done) apply(it.m, heldKeys(it.buffered ?? {}, changed));
    onDragEnd?.(d.primary);
    refreshGizmo();
  }
  // An item leaves the running drag. The last one leaving ends the drag.
  function leave(id) {
    drag.items = drag.items.filter((x) => x.id !== id);
    if (drag.items.length) return;
    clearTimeout(liveTimer); liveTimer = 0;
    const primary = drag.primary; drag = null;
    onDragEnd?.(primary);
  }
  // Locked by someone else mid-drag: that object goes back to its pre-drag transform and the drag goes on without it.
  function abortItem(id) {
    const d = drag?.items.find((x) => x.id === id);
    if (!d) return;
    leave(id);
    apply(d.m, { ...d.start, ...(d.buffered ?? {}) });
    emit(d.m, pick(stateOf(d.m), TRANSFORM));
    if (!drag) gizmo.detach();
  }

  function resize() {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + 'px'; renderer.domElement.style.height = h + 'px';
    fitCamera(w / h);
  }
  // Sizes the active camera: perspective takes the aspect, orthographic a frustum of orthoHalf height.
  function fitCamera(a) {
    aspect = a;
    if (camera === ortho) {
      const h = orthoHalf;
      Object.assign(ortho, { left: -h * a, right: h * a, top: h, bottom: -h });
      ortho.updateProjectionMatrix();
    } else { persp.aspect = a; persp.updateProjectionMatrix(); }
  }
  // Switches the active camera. Orthographic keeps the apparent size of the perspective view at the orbit distance.
  function useCamera(next) {
    if (next === camera) return;
    tw.on = false;
    if (next === ortho) { orthoHalf = camera.position.distanceTo(orbit.target) * Math.tan(THREE.MathUtils.degToRad(persp.fov) / 2); ortho.zoom = 1; }
    next.position.copy(camera.position); next.quaternion.copy(camera.quaternion);
    camera = next; orbit.object = camera; gizmo.camera = camera;
    fitCamera(aspect); orbit.update();
  }
  // Eased move of camera and orbit target. Instant with prefers-reduced-motion.
  function moveTo(pos, target) {
    if (reducedMotion()) { camera.position.copy(pos); orbit.target.copy(target); tw.on = false; return; }
    tw.p0.copy(camera.position); tw.g0.copy(orbit.target); tw.p1.copy(pos); tw.g1.copy(target);
    tw.t0 = performance.now(); tw.on = true;
  }
  function stepTween() {
    if (!tw.on) return;
    const k = Math.min(1, (performance.now() - tw.t0) / TWEEN_MS);
    const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    camera.position.lerpVectors(tw.p0, tw.p1, e);
    orbit.target.lerpVectors(tw.g0, tw.g1, e);
    if (k >= 1) tw.on = false;
  }
  function setView(view) {
    const off = viewOffset(view, camera.position.distanceTo(orbit.target) || 8);
    if (!off) return false;
    if (view === 'persp') useCamera(persp);
    moveTo(new THREE.Vector3(...off).add(orbit.target), orbit.target.clone());
    return true;
  }
  const toggleOrtho = () => { useCamera(camera === persp ? ortho : persp); return camera === ortho; };
  function resetCamera() {
    useCamera(persp);
    moveTo(new THREE.Vector3(...HOME.pos), new THREE.Vector3(...HOME.target));
  }
  // Frames the given objects (default: selection, or the whole scene when nothing is selected), keeping the view direction.
  function frameSelection(ids = getSelection()) {
    const list = (ids.length ? ids.map((id) => byId.get(id)) : objects).filter(Boolean);
    const box = new THREE.Box3();
    for (const m of list) box.expandByObject(m);
    if (box.isEmpty()) return false;
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.5);
    const dir = new THREE.Vector3().subVectors(camera.position, orbit.target);
    if (!dir.lengthSq()) dir.fromArray(viewOffset('persp', 1));
    moveTo(c.clone().addScaledVector(dir.normalize(), frameDistance(r, persp.fov)), c);
    if (camera === ortho) { ortho.zoom = orthoHalf / (1.2 * r); ortho.updateProjectionMatrix(); }
    return true;
  }

  // Copies the given objects (default: selection) at +0.5 on x, named "Cube 2", "Cube 3"; the copies become the selection.
  function duplicate(ids = getSelection()) {
    if (!canEdit()) return [];
    const src = ids.map((id) => byId.get(id)).filter(Boolean);
    if (!src.length) return [];
    const taken = new Set(objects.map((m) => m.name));
    const made = src.map((m) => {
      const base = stateOf(m);
      const name = copyName(base.name, taken); taken.add(name);
      const [x, y, z] = base.position;
      const s = normalize({ ...base, id: crypto.randomUUID(), name, position: [x + 0.5, y, z], order: nextOrder() });
      const nm = build(s);
      onLocalAdd?.(stateOf(nm));
      return nm;
    });
    setSelection(made);
    onChange?.();
    return made.map((m) => m.userData.id);
  }

  // Moves the given movable objects (default: selection) as one group so the lowest bottom sits on y = 0.
  function dropToGround(ids = getSelection()) {
    if (!canEdit()) return false;
    const list = ids.map((id) => byId.get(id)).filter(Boolean);
    const blocked = list.filter((m) => m.userData.lockedBy).map((m) => m.userData.id);
    if (blocked.length) onBlocked?.(blocked);
    const lows = [], ok = [];
    for (const m of list.filter(canMove)) {
      const b = new THREE.Box3().setFromObject(m);
      if (!b.isEmpty()) { lows.push(b.min.y); ok.push(m); }
    }
    const dy = groundOffset(lows);
    if (!dy) return false;
    for (const m of ok) m.position.y += dy;
    emitBatch(ok.map((m) => ({ m, patch: pick(stateOf(m), ['position']) })));
    onChange?.();
    if (!drag) refreshGizmo();
    return true;
  }

  // Snap steps: { translate, rotateDeg, scale }, null = off. true/false keep the old on/off switch.
  function setSnap(cfg) {
    snapCfg = normalizeSnap(cfg === true ? LEGACY_SNAP : cfg === false ? {} : cfg);
    if (snapOn(snapCfg)) snapMemo = snapCfg;
    applySnap();
    onSnapChange?.({ ...snapCfg });
  }
  const toggleSnap = () => setSnap(snapOn(snapCfg) ? {} : snapMemo);

  // Keyboard: on the host only, never window. Inputs and Monaco keep their own keys (actionFor).
  function runAction(a) {
    if (MODES[a]) return gizmo.setMode(MODES[a]);
    if (a.startsWith('view:')) return setView(a.slice(5));
    switch (a) {
      case 'frame': return frameSelection();
      case 'delete': return canEdit() && removeMany(getSelection());
      case 'duplicate': return canEdit() && duplicate();
      case 'select-all': return selectMany(objects.map((m) => m.userData.id));
      case 'deselect': return setSelection([]);
      case 'snap': return toggleSnap();
      case 'ortho': return toggleOrtho();
      case 'reset-camera': return resetCamera();
    }
  }
  host.addEventListener('keydown', (e) => {
    const a = actionFor(e, { mac: MAC });
    if (!a) return;
    e.preventDefault();
    runAction(a);
  });

  let running = true;
  renderer.setAnimationLoop(() => {
    if (!running || !host.clientWidth) return;
    stepTween();
    orbit.update();
    if (selected) outline.setFromObject(selected);
    for (const b of selBoxes) b.update();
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
  const ro = new ResizeObserver(resize); ro.observe(host);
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
    const helpers = [outline, gizmoHelper, grid, remoteGroup, selGroup];
    const vis = helpers.map((h) => h.visible);
    helpers.forEach((h) => { h.visible = false; });
    const w = 160, h = 120;
    renderer.setScissorTest(false);
    renderer.setSize(w, h, false); fitCamera(w / h);
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    helpers.forEach((h, i) => { h.visible = vis[i]; });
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
    const d = drag?.items.find((x) => x.id === id);
    if (d) {
      const held = {};
      for (const k of TRANSFORM) if (k in changed) { held[k] = changed[k]; delete changed[k]; }
      d.buffered = { ...d.buffered, ...held };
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

  // Remote lock: user is the other editor ({ id, name, color }) or null. Locked objects cannot be attached or moved.
  function setLockedBy(id, user) {
    const m = byId.get(id); if (!m) return;
    m.userData.lockedBy = user ?? null;
    if (!selection.includes(m)) return;
    if (m.userData.lockedBy) abortItem(id);
    if (!drag) refreshGizmo();
    if (m === selected) onSelect?.(m, meta(m));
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

  // Call when canEdit() may have changed (role change). Cancels a running drag if editing is now off.
  function refreshEditable() {
    if (!canEdit()) for (const d of drag?.items ?? []) abortItem(d.id);
    if (!drag) refreshGizmo();
  }

  function setVisible(o, v) {
    o.visible = v; o.userData.visible = v;
    if (!v && selection.includes(o)) setSelection(selection.filter((x) => x !== o));
  }
  function setLocked(o, v) {
    o.userData.locked = v;
    if (!selection.includes(o)) return;
    if (!drag) refreshGizmo();
    onSelect?.(selected, meta(selected));
  }

  return {
    dispose() { clearTimeout(liveTimer); renderer.setAnimationLoop(null); ro.disconnect(); orbit.dispose(); gizmo.dispose(); disposeTree(scene); disposeTree(axScene); renderer.dispose(); },
    add, select, remove, exportGlb, thumbnail, serialize: getObjects, restore, commit,
    addObject, updateObject, removeObject, getObject, getObjects, setRemoteSelections, setLockedBy, projectToScreen, setAssetLoader, addFrameListener,
    getSelection, selectMany, duplicate, dropToGround, refreshEditable,
    setSnap, getSnap: () => ({ ...snapCfg }), toggleSnap,
    setView, toggleOrtho, frameSelection, resetCamera, keymap: KEYMAP,
    get objects() { return objects; }, get selected() { return selected; },
    get selectedId() { return selected?.userData.id ?? null; },
    setMode: (m) => gizmo.setMode(m),
    setSpace: (s) => gizmo.setSpace(s),
    setVisible, setLocked,
    setColor, setPreset, setMat,
    pause: (p) => { running = !p; },
    resize,
  };
}
