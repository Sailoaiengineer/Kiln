// Interactive Three.js 3D background for the code editor and sign-in screen.
// Lazy-loaded so unit tests and environments without WebGL never fail.
import * as THREE from 'three';

function buildSculpture() {
  const group = new THREE.Group();

  // Faceted obsidian-graphite core
  const coreGeo = new THREE.IcosahedronGeometry(1.18, 0);
  const coreMat = new THREE.MeshStandardMaterial({
    color: 0x24242b,
    roughness: 0.38,
    metalness: 0.72,
    flatShading: true,
  });
  const core = new THREE.Mesh(coreGeo, coreMat);
  group.add(core);

  // Subtle kiln-ember inner glow
  const innerGeo = new THREE.OctahedronGeometry(0.62, 0);
  const innerMat = new THREE.MeshStandardMaterial({
    color: 0xe86a2a,
    emissive: 0xe86a2a,
    emissiveIntensity: 0.65,
    roughness: 0.3,
    metalness: 0.2,
  });
  const inner = new THREE.Mesh(innerGeo, innerMat);
  group.add(inner);

  // Precision chamfered wireframe cage
  const cageGeo = new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1.36, 0));
  const cageMat = new THREE.LineBasicMaterial({
    color: 0xe86a2a,
    transparent: true,
    opacity: 0.64,
  });
  const cage = new THREE.LineSegments(cageGeo, cageMat);
  group.add(cage);

  // Orbiting studio ring
  const ringGeo = new THREE.TorusGeometry(1.78, 0.016, 12, 64);
  const ringMat = new THREE.MeshStandardMaterial({
    color: 0x9b9a97,
    roughness: 0.4,
    metalness: 0.85,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.rotation.x = Math.PI * 0.38;
  ring.rotation.y = Math.PI * 0.16;
  group.add(ring);

  return { group, core, inner, cage, ring };
}

function createStage(host, { interactive = true, showGrid = true, fov = 38 } = {}) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.className = 'bg3d-canvas';
  renderer.domElement.setAttribute('aria-hidden', 'true');
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(fov, 1, 0.1, 100);
  let distance = 5.4;
  camera.position.set(0, 0.45, distance);

  // Studio rim lighting (warm kiln-ember key + cool studio fill)
  const key = new THREE.DirectionalLight(0xf57e42, 2.9);
  key.position.set(3.5, 4.0, 3.2);
  const rim = new THREE.DirectionalLight(0x8fa4c4, 1.35);
  rim.position.set(-4.0, -1.5, -3.0);
  const amb = new THREE.HemisphereLight(0xecebe8, 0x0b0b0c, 0.55);
  scene.add(key, rim, amb);

  if (showGrid) {
    const grid = new THREE.GridHelper(16, 24, 0x2c2b30, 0x19191c);
    grid.position.y = -2.1;
    if (Array.isArray(grid.material)) {
      grid.material.forEach((m) => { m.transparent = true; m.opacity = 0.45; });
    } else {
      grid.material.transparent = true;
      grid.material.opacity = 0.45;
    }
    scene.add(grid);
  }

  const { group, cage, ring } = buildSculpture();
  group.rotation.set(0.32, 0.58, 0.08);
  scene.add(group);

  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  let paused = false;
  let dragging = false;
  let dragMode = 'orbit'; // 'orbit' | 'pan'
  let lastX = 0;
  let lastY = 0;
  let raf = 0;
  let velX = 0;
  let velY = 0;

  const resize = () => {
    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    renderer.render(scene, camera);
  };

  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  const onPointerDown = (e) => {
    if (!interactive) return;
    if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
    dragging = true;
    dragMode = (e.button === 2 || e.shiftKey) ? 'pan' : 'orbit';
    lastX = e.clientX;
    lastY = e.clientY;
    velX = 0;
    velY = 0;
    try { renderer.domElement.setPointerCapture(e.pointerId); } catch {}
    host.classList.add('dragging');
    e.preventDefault();
  };

  const onPointerMove = (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (dragMode === 'pan') {
      const scale = distance * 0.0014;
      group.position.x = Math.max(-2.6, Math.min(2.6, group.position.x + dx * scale));
      group.position.y = Math.max(-1.8, Math.min(1.8, group.position.y - dy * scale));
    } else {
      group.rotation.y += dx * 0.008;
      group.rotation.x += dy * 0.008;
      velX = dx * 0.0025;
      velY = dy * 0.0025;
    }
    renderer.render(scene, camera);
  };

  const onPointerUp = (e) => {
    if (!dragging) return;
    dragging = false;
    try { renderer.domElement.releasePointerCapture(e.pointerId); } catch {}
    host.classList.remove('dragging');
  };

  const onWheel = (e) => {
    if (!interactive) return;
    e.preventDefault();
    distance = Math.max(2.8, Math.min(9.5, distance + e.deltaY * 0.003));
    camera.position.z = distance;
    renderer.render(scene, camera);
  };

  const onContext = (e) => { if (interactive) e.preventDefault(); };

  if (interactive) {
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false });
    renderer.domElement.addEventListener('contextmenu', onContext);
  }

  let lastT = performance.now();
  const tick = (now) => {
    if (paused) return;
    raf = requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    if (!dragging) {
      if (!reduceMotion) {
        group.rotation.y += dt * 0.14 + velX;
        group.rotation.x += velY;
        cage.rotation.y -= dt * 0.06;
        ring.rotation.z += dt * 0.09;
      } else {
        group.rotation.y += velX;
        group.rotation.x += velY;
      }
      velX *= 0.92;
      velY *= 0.92;
    }
    renderer.render(scene, camera);
  };
  if (!reduceMotion) raf = requestAnimationFrame(tick);

  return {
    setPaused(p) {
      paused = !!p;
      if (paused) { cancelAnimationFrame(raf); raf = 0; }
      else if (!reduceMotion && !raf) { lastT = performance.now(); raf = requestAnimationFrame(tick); }
      else { renderer.render(scene, camera); }
    },
    resetView() {
      group.position.set(0, 0, 0);
      group.rotation.set(0.32, 0.58, 0.08);
      distance = 5.4;
      camera.position.z = distance;
      renderer.render(scene, camera);
    },
    dispose() {
      paused = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      if (interactive) {
        renderer.domElement.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        renderer.domElement.removeEventListener('wheel', onWheel);
        renderer.domElement.removeEventListener('contextmenu', onContext);
      }
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}

export function mountEditorBg3d(editorCol) {
  const stage = editorCol.querySelector('#bg3d');
  if (!stage) return null;
  const ctrl = createStage(stage, { interactive: true, showGrid: true });
  if (!ctrl) return null;

  let mode = localStorage.getItem('kiln.bg3d') || 'ambient'; // 'ambient' | 'move' | 'off'
  if (!['ambient', 'move', 'off'].includes(mode)) mode = 'ambient';
  let altHeld = false;
  let middleHeld = false;

  const sync = () => {
    const grab = mode === 'move' || (mode === 'ambient' && (altHeld || middleHeld));
    editorCol.classList.toggle('bg3d-on', mode !== 'off');
    editorCol.classList.toggle('bg3d-grab', grab);
    stage.hidden = mode === 'off';
    ctrl.setPaused(mode === 'off');
    const btn = editorCol.querySelector('[data-act="bg3d-cycle"]');
    if (btn) {
      const lbl = mode === 'ambient' ? '3D BG: Ambient' : mode === 'move' ? '3D BG: Move 3D' : '3D BG: Off';
      btn.textContent = lbl;
      btn.classList.toggle('on', mode === 'move');
      btn.setAttribute('aria-pressed', String(mode !== 'off'));
    }
  };

  const onKeyDown = (e) => {
    if (e.key === 'Alt' && !altHeld) { altHeld = true; sync(); }
  };
  const onKeyUp = (e) => {
    if (e.key === 'Alt' && altHeld) { altHeld = false; sync(); }
  };
  const onBlur = () => {
    if (altHeld || middleHeld) { altHeld = false; middleHeld = false; sync(); }
  };
  const onMouseDown = (e) => {
    if (e.button === 1 && mode === 'ambient') {
      middleHeld = true;
      sync();
    }
  };
  const onMouseUp = (e) => {
    if (e.button === 1 && middleHeld) {
      middleHeld = false;
      sync();
    }
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  editorCol.addEventListener('mousedown', onMouseDown, true);
  window.addEventListener('mouseup', onMouseUp);

  sync();

  return {
    cycle() {
      mode = mode === 'ambient' ? 'move' : mode === 'move' ? 'off' : 'ambient';
      try { localStorage.setItem('kiln.bg3d', mode); } catch {}
      sync();
      return mode;
    },
    setHasFile(hasFile) {
      editorCol.classList.toggle('has-file', !!hasFile);
    },
    reset() { ctrl.resetView(); },
    dispose() {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      editorCol.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('mouseup', onMouseUp);
      ctrl.dispose();
    },
  };
}

export function mountSigninBg3d(artHost) {
  if (!artHost) return null;
  const stage = artHost.querySelector('#signin-3d');
  if (!stage) return null;
  return createStage(stage, { interactive: true, showGrid: false, fov: 36 });
}
