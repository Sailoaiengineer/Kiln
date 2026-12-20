// Where the in-app server's SQLite file lives between visits.
// 1. IndexedDB in this browser or app window: fast, always tried.
// 2. The artifact's private per-person store (db capability, data/users/<you>/), so data survives a cleared browser
//    and follows the person to the installed app and other devices. Saved as base64 chunks under 256 KiB each.
const IDB = 'kiln-app', STORE = 'kv', KEY = 'sqlite';
const CHUNK = 180_000; // base64 characters per document

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(IDB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbGet() {
  try { const d = await idb(); return await new Promise((res) => { const q = d.transaction(STORE).objectStore(STORE).get(KEY); q.onsuccess = () => res(q.result ?? null); q.onerror = () => res(null); }); } catch { return null; }
}
async function idbPut(v) {
  try { const d = await idb(); await new Promise((res, rej) => { const t = d.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(v, KEY); t.oncomplete = res; t.onerror = () => rej(t.error); }); return true; } catch { return false; }
}

const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36) + ':' + s.length; };

async function cloud() {
  try {
    const use = window.claude?.use;
    if (!use) return null;
    const timeout = new Promise((r) => setTimeout(() => r(null), 8000));
    const [db, user] = await Promise.race([Promise.all([use('db'), use('user')]), timeout.then(() => [null, null])]);
    const id = db && user ? await user.id() : null;
    return id ? { db, col: db.collection('data/users/' + id) } : null;
  } catch { return null; }
}

export async function loadSaved(status) {
  const local = await idbGet();
  status('Checking your saved workspace');
  const c = await cloud();
  let remote = null;
  if (c) {
    try {
      const meta = await c.col.doc('kiln-meta').get();
      const m = meta.exists ? meta.data() : null;
      if (m && (!local || m.savedAt > local.savedAt)) {
        const parts = [];
        for (let i = 0; i < m.chunks; i++) { const s = await c.col.doc('kiln-' + i).get(); parts.push(s.data()?.b ?? ''); }
        const all = parts.join('');
        if (hash(all) === m.hash) remote = { bytes: unb64(all), savedAt: m.savedAt };
      }
    } catch (e) { console.warn('[kiln] cloud load failed', e); }
  }
  return { saved: remote ?? local, cloud: c };
}

// Debounced saver: local quickly, cloud less often and only the chunks that changed.
export function createSaver(exportBytes, cloudStore, onState) {
  let localTimer = null, cloudTimer = null, cloudBusy = false, cloudAgain = false;
  const written = new Map(); // chunk index -> hash
  let lastChunks = 0;
  async function saveCloud() {
    if (!cloudStore) return;
    if (cloudBusy) { cloudAgain = true; return; }
    cloudBusy = true;
    try {
      const savedAt = Date.now();
      const all = b64(exportBytes());
      const n = Math.ceil(all.length / CHUNK) || 1;
      for (let i = 0; i < n; i++) {
        const part = all.slice(i * CHUNK, (i + 1) * CHUNK), h = hash(part);
        if (written.get(i) === h) continue;
        await cloudStore.col.doc('kiln-' + i).set({ b: part });
        written.set(i, h);
      }
      await cloudStore.col.doc('kiln-meta').set({ savedAt, chunks: n, hash: hash(all), app: 'kiln-0.4.0' });
      for (let i = n; i < lastChunks; i++) { await cloudStore.col.doc('kiln-' + i).delete().catch(() => {}); written.delete(i); }
      lastChunks = n;
      onState?.('saved');
    } catch (e) { console.warn('[kiln] cloud save failed', e); onState?.('local-only', e); }
    cloudBusy = false;
    if (cloudAgain) { cloudAgain = false; saveCloud(); }
  }
  const saveLocal = async () => { const ok = await idbPut({ bytes: exportBytes(), savedAt: Date.now() }); if (!ok) onState?.('unsaved'); };
  const now = () => { clearTimeout(localTimer); clearTimeout(cloudTimer); return Promise.all([saveLocal(), saveCloud()]); };
  addEventListener('pagehide', () => { saveLocal(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') now(); });
  return {
    touch() {
      clearTimeout(localTimer); localTimer = setTimeout(saveLocal, 800);
      clearTimeout(cloudTimer); cloudTimer = setTimeout(saveCloud, 6000);
    },
    now,
  };
}
