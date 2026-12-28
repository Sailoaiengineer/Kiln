// Asset library client: REST calls for the project's GLB library, plus a cached loader the modeler uses for 'glb' objects.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export const MAX_GLB_BYTES = 20 * 1024 * 1024;
const GLB_MAGIC = 'glTF';

const parseGlb = (url) => new GLTFLoader().loadAsync(url).then((g) => g.scene);

// Centre the model on the origin and scale its longest side to 1 unit, so imports compare with primitives.
function fitToUnitBox(root) {
  // Wrap so the GLB root keeps its own transform; the wrapper does the fit.
  const fit = new THREE.Group().add(root);
  const holder = new THREE.Group().add(fit);
  const box = new THREE.Box3().setFromObject(holder);
  if (box.isEmpty()) return holder;
  const size = box.getSize(new THREE.Vector3());
  const k = 1 / (Math.max(size.x, size.y, size.z) || 1);
  fit.scale.setScalar(k);
  fit.position.copy(box.getCenter(new THREE.Vector3())).multiplyScalar(-k);
  holder.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  return holder;
}

// api: the (method, path, body, opts) fetch wrapper from src/api.js. tokenFn returns the session token for the file URL.
// parse(url) -> Promise<THREE.Object3D> is injectable so tests can run without a GLTF parser or network.
export function createAssetClient({ api, projectId, tokenFn = () => '', parse = parseGlb }) {
  const cache = new Map(); // assetId -> Promise<root>, one parse per asset (in flight or done)
  const fileUrl = (id) => `/api/assets/${encodeURIComponent(id)}/file?token=${encodeURIComponent(tokenFn())}`;

  return {
    list: () => api('GET', `/api/projects/${projectId}/assets`),

    // replace: the model with this name is swapped for this file (the server's ?replace=1), not added beside it.
    async upload(file, name, { replace = false } = {}) {
      if (file.size > MAX_GLB_BYTES) throw new Error('File is larger than the 20 MB limit');
      const magic = new TextDecoder().decode(await file.slice(0, 4).arrayBuffer());
      if (magic !== GLB_MAGIC) throw new Error('Not a GLB file: choose a binary glTF (.glb) model');
      return api('POST', `/api/projects/${projectId}/assets?name=${encodeURIComponent(name)}${replace ? '&replace=1' : ''}`, file);
    },

    rename: (id, name) => api('PATCH', `/api/assets/${encodeURIComponent(id)}`, { name }),

    remove(id) {
      cache.delete(id);
      return api('DELETE', `/api/assets/${encodeURIComponent(id)}`);
    },

    // Each call gets its own copy; materials are cloned too so recolouring one instance leaves the others alone.
    loader(assetId) {
      if (!cache.has(assetId)) {
        const p = parse(fileUrl(assetId)).then(fitToUnitBox);
        p.catch(() => cache.delete(assetId)); // a failed download or parse can be retried
        cache.set(assetId, p);
      }
      return cache.get(assetId).then((root) => {
        const copy = root.clone(true);
        copy.traverse((o) => { if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone(); });
        return copy;
      });
    },
  };
}

// Binary glTF of every object in the modeler's scene, as a Blob for "Save to library".
export async function exportSceneGlb(modeler) {
  return new Blob([await modeler.exportGlb()], { type: 'model/gltf-binary' });
}
