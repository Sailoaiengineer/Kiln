import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const ACCENT = 0xF97316;
const geos = {
  cube: () => new THREE.BoxGeometry(1, 1, 1),
  sphere: () => new THREE.SphereGeometry(0.6, 48, 32),
  cylinder: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 48),
  cone: () => new THREE.ConeGeometry(0.55, 1.1, 48),
  plane: () => new THREE.PlaneGeometry(2, 2),
  torus: () => new THREE.TorusGeometry(0.5, 0.18, 24, 64),
};
export const presets = {
  Standard: { roughness: 0.5, metalness: 0.1, transmission: 0, opacity: 1 },
  Metal: { roughness: 0.25, metalness: 1, transmission: 0, opacity: 1 },
  Glass: { roughness: 0.05, metalness: 0, transmission: 0.9, opacity: 0.6 },
  Matte: { roughness: 1, metalness: 0, transmission: 0, opacity: 1 },
};

export function createModeler(host, { onChange, onSelect }) {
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
  gizmo.addEventListener('dragging-changed', (e) => { orbit.enabled = !e.value; if (!e.value) onChange?.(); });
  gizmo.addEventListener('objectChange', () => onSelect?.(selected));
  const gizmoHelper = gizmo.getHelper ? gizmo.getHelper() : gizmo;
  scene.add(gizmoHelper);

  // Axis gizmo in the corner
  const axes = new THREE.AxesHelper(0.8);
  const axScene = new THREE.Scene(); axScene.add(axes);
  const axCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);

  const objects = [];
  let selected = null;
  const outline = new THREE.BoxHelper(undefined, ACCENT);
  outline.visible = false; outline.userData.helper = true;
  scene.add(outline);
  let counts = {};

  function add(type, color = '#CBD5E1', pos) {
    const mat = new THREE.MeshPhysicalMaterial({ color, ...presets.Standard, transparent: true });
    const mesh = new THREE.Mesh(geos[type](), mat);
    mesh.castShadow = true;
    counts[type] = (counts[type] || 0) + 1;
    mesh.name = type[0].toUpperCase() + type.slice(1) + (counts[type] > 1 ? ' ' + counts[type] : '');
    mesh.userData = { type, preset: 'Standard', visible: true, locked: false };
    if (type === 'plane') mesh.rotation.x = -Math.PI / 2;
    const n = objects.length;
    mesh.position.copy(pos ?? new THREE.Vector3((n % 3) * 1.6 - 1.6, type === 'plane' ? 0.01 : 0.6, Math.floor(n / 3) * -1.6));
    scene.add(mesh); objects.push(mesh);
    select(mesh); onChange?.();
    return mesh;
  }
  function select(obj) {
    selected = obj;
    if (obj && !obj.userData.locked) gizmo.attach(obj); else gizmo.detach();
    outline.visible = !!obj;
    if (obj) outline.setFromObject(obj);
    onSelect?.(obj);
  }
  function remove(obj = selected) {
    if (!obj) return;
    scene.remove(obj); objects.splice(objects.indexOf(obj), 1);
    select(null); onChange?.();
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
    select(hit ? hit.object : null);
  });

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
  });

  async function exportGlb(objs = objects) {
    const group = new THREE.Group();
    objs.forEach((o) => group.add(o.clone()));
    return new GLTFExporter().parseAsync(group, { binary: true });
  }

  // Thumbnail of the current scene objects as a data URL
  function thumbnail() {
    const prev = [selected, outline.visible, grid.visible];
    outline.visible = false; gizmoHelper.visible = false; grid.visible = false;
    const w = 160, h = 120;
    const old = new THREE.Vector2(); renderer.getSize(old);
    renderer.setScissorTest(false);
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    grid.visible = prev[2]; outline.visible = prev[1]; gizmoHelper.visible = true;
    resize();
    return url;
  }

  const serialize = () => objects.map((o) => ({ type: o.userData.type, name: o.name, preset: o.userData.preset, color: '#' + o.material.color.getHexString(), p: o.position.toArray(), r: o.rotation.toArray().slice(0, 3), s: o.scale.toArray() }));
  function restore(list) {
    objects.slice().forEach((o) => scene.remove(o));
    objects.length = 0; counts = {};
    for (const d of list) {
      const m = add(d.type, d.color, new THREE.Vector3(...d.p));
      m.name = d.name; m.rotation.set(...d.r); m.scale.set(...d.s);
      Object.assign(m.material, presets[d.preset]); m.userData.preset = d.preset;
    }
    select(null);
  }

  return {
    add, select, remove, exportGlb, thumbnail, serialize, restore,
    get objects() { return objects; }, get selected() { return selected; },
    setMode: (m) => gizmo.setMode(m),
    setSpace: (s) => gizmo.setSpace(s),
    setSnap: (on) => { gizmo.setTranslationSnap(on ? 0.25 : null); gizmo.setRotationSnap(on ? THREE.MathUtils.degToRad(15) : null); gizmo.setScaleSnap(on ? 0.25 : null); },
    setVisible: (o, v) => { o.visible = v; o.userData.visible = v; if (!v && o === selected) select(null); },
    setLocked: (o, v) => { o.userData.locked = v; if (o === selected) select(o); },
    setColor: (o, c) => { o.material.color.set(c); onChange?.(); },
    setPreset: (o, p) => { Object.assign(o.material, presets[p]); o.userData.preset = p; o.material.needsUpdate = true; onSelect?.(o); onChange?.(); },
    setMat: (o, k, v) => { o.material[k] = v; },
    pause: (p) => { running = !p; },
    resize,
  };
}
