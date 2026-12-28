// Where the in-app server's SQLite file lives between visits.
// 1. IndexedDB in this browser or app window: fast, always tried.
// 2. The artifact's private per-person store (db capability, data/users/<you>/), so data survives a cleared browser
//    and follows the person to the installed app and other devices. Saved as base64 chunks under 256 KiB each.
const IDB = 'kiln-app', STORE = 'kv';
const OWNER = 'kiln.owner'; // localStorage: Claude account whose workspace this browser opened last
let key = 'sqlite'; // one record per Claude account ('sqlite:<id>'), so people sharing a browser never open each other's work
const CHUNK = 180_000; // base64 characters per document

// Kept open: a save started while the page closes must reach IndexedDB without waiting for a connection first.
let conn = null;
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(IDB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => { conn = r.result; conn.onclose = () => { conn = null; }; res(conn); };
    r.onerror = () => rej(r.error);
  });
}
async function idbGet(k) {
  try { const d = conn ?? await idb(); return await new Promise((res) => { const q = d.transaction(STORE).objectStore(STORE).get(k); q.onsuccess = () => res(q.result ?? null); q.onerror = () => res(null); }); } catch { return null; }
}
async function idbPut(v) {
  try { const d = conn ?? await idb(); await new Promise((res, rej) => { const t = d.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(v, key); t.commit?.(); t.oncomplete = res; t.onerror = t.onabort = () => rej(t.error); }); return true; } catch { return false; }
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
    return id ? { id, db, col: db.collection('data/users/' + id) } : null;
  } catch { return null; }
}

const readable = (v) => !!v?.bytes && String.fromCharCode(...v.bytes.subarray(0, 15)) === 'SQLite format 3';

// Every tab holds the whole workspace in memory and saves all of it, so a second tab would overwrite the first one's work.
// This waits until the other tab is closed.
export function onlyTab(status) {
  if (!navigator.locks) return Promise.resolve();
  return new Promise((go) => {
    const wait = setTimeout(() => status('Kiln is open in another tab. Close it to continue here.'), 700);
    navigator.locks.request('kiln-app', () => { clearTimeout(wait); go(); return new Promise(() => {}); }) // held until this page closes
      .catch(() => { clearTimeout(wait); go(); }); // locks are not allowed in this frame
  });
}

export async function loadSaved(status) {
  status('Checking your saved workspace');
  const c = await cloud();
  const last = localStorage.getItem(OWNER);
  const owner = c?.id ?? last;
  if (owner) key = 'sqlite:' + owner;
  if (c) {
    if (last && last !== c.id) localStorage.removeItem('kiln.token'); // the session belongs to the other account's workspace
    localStorage.setItem(OWNER, c.id);
  }
  // Records from before there was one per account belong to whoever opens Kiln first.
  const kept = await idbGet(key) ?? (c && last ? null : await idbGet('sqlite'));
  const local = readable(kept) ? kept : null;
  let remote = null;
  if (c) {
    try {
      const meta = await c.col.doc('kiln-meta').get();
      const m = meta.exists ? meta.data() : null;
      if (m) { c.slot = m.slot ?? ''; c.chunks = m.chunks; }
      if (m && (!local || m.savedAt > local.savedAt)) {
        const parts = [];
        for (let i = 0; i < m.chunks; i++) { const s = await c.col.doc(`kiln-${m.slot ?? ''}${i}`).get(); parts.push(s.data()?.b ?? ''); }
        const all = parts.join('');
        if (hash(all) === m.hash) remote = { bytes: unb64(all), savedAt: m.savedAt };
      }
    } catch (e) { console.warn('[kiln] cloud load failed', e); }
  }
  return { saved: remote ?? kept, cloud: c };
}

// Debounced saver: local quickly, cloud less often and only the chunks that changed.
export function createSaver(exportBytes, cloudStore, onState) {
  let localTimer = null, cloudTimer = null, cloudBusy = false, cloudAgain = false, localSince = 0, cloudSince = 0;
  const written = new Map(); // chunk document -> hash
  const slots = { [cloudStore?.slot ?? '']: cloudStore?.chunks ?? 0 }; // slot -> chunks stored in it
  let live = cloudStore?.slot ?? ''; // the slot kiln-meta points at
  async function saveCloud() {
    if (!cloudStore) return;
    if (cloudBusy) { cloudAgain = true; return; }
    cloudBusy = true; cloudSince = 0;
    try {
      const savedAt = Date.now();
      const all = b64(exportBytes());
      const n = Math.ceil(all.length / CHUNK) || 1;
      // Written beside the live copy; kiln-meta switches to it at the end, so a save cut short leaves the old copy whole.
      const slot = live === 'a-' ? 'b-' : 'a-';
      const doc = (s, i) => cloudStore.col.doc(`kiln-${s}${i}`);
      for (let i = 0; i < n; i++) {
        const part = all.slice(i * CHUNK, (i + 1) * CHUNK), h = hash(part);
        if (written.get(slot + i) === h) continue;
        written.delete(slot + i);
        await doc(slot, i).set({ b: part });
        written.set(slot + i, h);
      }
      await cloudStore.col.doc('kiln-meta').set({ savedAt, slot, chunks: n, hash: hash(all), app: 'kiln-0.4.0' });
      const before = live; live = slot;
      for (let i = n; i < (slots[slot] ?? 0); i++) { await doc(slot, i).delete().catch(() => {}); written.delete(slot + i); }
      slots[slot] = n;
      if (before === '') { for (let i = 0; i < slots['']; i++) await doc('', i).delete().catch(() => {}); slots[''] = 0; } // the layout before slots
      onState?.('saved');
    } catch (e) { console.warn('[kiln] cloud save failed', e); onState?.('local-only', e); }
    cloudBusy = false;
    if (cloudAgain) { cloudAgain = false; saveCloud(); }
  }
  const saveLocal = async () => {
    localSince = 0; clearTimeout(localTimer);
    const ok = await idbPut({ bytes: exportBytes(), savedAt: Date.now() });
    onState?.(ok ? 'saved' : 'unsaved');
    if (!ok) { clearTimeout(localTimer); localTimer = setTimeout(saveLocal, 5000); } // storage full or blocked: keep trying
  };
  const now = () => { clearTimeout(localTimer); clearTimeout(cloudTimer); return Promise.all([saveLocal(), saveCloud()]); };
  addEventListener('pagehide', () => { saveLocal(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') now(); });
  return {
    touch() {
      // After a short pause, but never later than 5 s (30 s for the cloud) into steady typing.
      const at = Date.now();
      localSince ||= at; cloudSince ||= at;
      clearTimeout(localTimer); localTimer = setTimeout(saveLocal, Math.max(0, Math.min(800, localSince + 5000 - at)));
      clearTimeout(cloudTimer); cloudTimer = setTimeout(saveCloud, Math.max(0, Math.min(6000, cloudSince + 30_000 - at)));
    },
    now,
  };
}
