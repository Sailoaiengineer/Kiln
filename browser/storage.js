// Where the in-app server's SQLite file lives between visits.
// 1. IndexedDB in this browser or app window: fast, always tried.
// 2. The artifact's private per-person store (db capability, data/users/<you>/), so data survives a cleared browser
//    and follows the person to the installed app and other devices. Saved as base64 chunks under 256 KiB each.
const IDB = 'kiln-app', STORE = 'kv', KEY = 'sqlite'; // plus ':<claude user id>' once the viewer is known, so accounts sharing a browser never see each other's data
const CHUNK = 180_000; // base64 characters per document

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(IDB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbGet(key) {
  const d = await idb();
  return new Promise((res, rej) => { const q = d.transaction(STORE).objectStore(STORE).get(key); q.onsuccess = () => res(q.result ?? null); q.onerror = () => rej(q.error); });
}
async function idbPut(key, v) {
  try { const d = await idb(); await new Promise((res, rej) => { const t = d.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(v, key); t.oncomplete = res; t.onerror = t.onabort = () => rej(t.error); }); return true; } catch { return false; }
}

const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36) + ':' + s.length; };

// One tab at a time: every tab holds the whole database in memory, so a second one would overwrite the first one's work.
// The lock is released when the tab closes. Browsers without Web Locks (or with storage blocked) carry on unlocked.
export async function holdTab(status) {
  if (!navigator.locks) return;
  const take = (opts) => new Promise((res, rej) => {
    navigator.locks.request('kiln-app', opts, (lock) => { res(!!lock); return lock ? new Promise(() => {}) : undefined; }).catch(rej);
  });
  try {
    if (await take({ ifAvailable: true })) return;
    status('Kiln is open in another tab. Close it to continue here.');
    await take({});
  } catch (e) { console.warn('[kiln] no tab lock', e); }
}

// { id, col } where either may be null. A null capability can mean "failed to load", so it never proves nothing is stored.
async function cloud() {
  const use = window.claude?.use;
  if (!use) return { id: null, col: null };
  let timer;
  const timeout = new Promise((r) => { timer = setTimeout(() => r({ id: null, col: null, slow: true }), 8000); });
  const open = (async () => {
    const [db, user] = await Promise.all([use('db'), use('user')]);
    const id = user ? await user.id() : null;
    return { id: id ?? null, col: db && id ? db.collection('data/users/' + id) : null };
  })().catch(() => ({ id: null, col: null, slow: true }));
  return Promise.race([open, timeout]).finally(() => clearTimeout(timer));
}

const chunkNames = (m) => m.parts ?? Array.from({ length: m.chunks }, (_, i) => 'kiln-' + i); // before 'parts', chunks were overwritten in place
async function readMeta(col) {
  const s = await col.doc('kiln-meta').get();
  if (s.exists) return s.data();
  if (s.metadata?.fromCache) throw new Error('The cloud copy could not be checked');
  return null;
}

// Which copy to open. `local.base` is the cloud version the local copy grew from: a cloud copy with another version holds
// changes this browser never saw, so it wins (and the local one is set aside). Copies from before `base` compare by time.
export function pickCopy(local, meta) {
  if (!meta) return local ? 'local' : 'none';
  if (!local) return 'cloud';
  if (local.base === undefined) return meta.savedAt > local.savedAt ? 'cloud' : 'local';
  return local.base === meta.savedAt ? 'local' : 'cloud';
}

// ownerOf(bytes) -> the Claude user id a database belongs to, or null.
export async function loadSaved(status, ownerOf) {
  status('Checking your saved workspace');
  const c = await cloud();
  const LAST = 'kiln.claudeUser';
  if (c.id) localStorage.setItem(LAST, c.id);
  const id = c.id ?? localStorage.getItem(LAST); // identity did not load this time: stay with the last known one
  const key = id ? KEY + ':' + id : KEY;
  let local = await idbGet(key).catch(() => null);
  if (!local && id) {
    const old = await idbGet(KEY).catch(() => null); // saved before copies were kept per account
    if (old && [null, id].includes(ownerOf(old.bytes))) local = old;
  }
  if (c.slow && !local) throw new Error('your saved workspace could not be reached. Reload to try again.');
  if (!c.col) return { saved: local, store: { key, col: null, base: local?.base ?? null } };
  try {
    const m = await readMeta(c.col);
    if (pickCopy(local, m) !== 'cloud') return { saved: local, store: { key, col: c.col, base: m?.savedAt ?? null, names: m ? chunkNames(m) : [] } };
    const names = chunkNames(m), parts = [];
    for (const n of names) parts.push((await c.col.doc(n).get()).data()?.b ?? '');
    const all = parts.join('');
    if (hash(all) !== m.hash) throw new Error('The cloud copy is incomplete');
    if (local) await idbPut(key + ':before-cloud', local);
    return { saved: { bytes: unb64(all), savedAt: m.savedAt, base: m.savedAt }, store: { key, col: c.col, base: m.savedAt, names } };
  } catch (e) {
    console.warn('[kiln] cloud load failed', e);
    // Never start empty over a copy that exists but could not be read: the first save would replace it.
    if (!local) throw new Error('your saved workspace could not be read. Reload to try again.');
    return { saved: local, store: { key, col: null, base: local.base ?? null } };
  }
}

// Waits for a pause of `ms`, but never longer than `max` after the first call.
function debounced(fn, ms, max) {
  let timer = null, since = 0;
  const cancel = () => { clearTimeout(timer); timer = null; };
  const call = () => {
    if (timer === null) since = Date.now();
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; fn(); }, Math.max(0, Math.min(ms, since + max - Date.now())));
  };
  return { call, cancel };
}

// Debounced saver: local quickly, cloud less often and only the chunks that changed.
export function createSaver(exportBytes, store, onState) {
  const { key, col } = store;
  let base = store.base, names = store.names ?? [], stopped = !col;
  let dirtyLocal = false, dirtyCloud = false, busy = false, again = false;
  let written = []; // [{ h, name }] per chunk of the last complete cloud save
  const attempts = new Set(); // versions this tab tried to write: a save can land even when its reply is lost

  async function saveLocal() {
    if (!dirtyLocal) return;
    dirtyLocal = false;
    // With the cloud unreachable `base` keeps its old value, so a cloud copy nobody has seen still wins next time.
    if (!await idbPut(key, { bytes: exportBytes(), savedAt: Date.now(), base })) { dirtyLocal = true; onState?.('unsaved'); }
  }
  // New chunks get new names and the meta document is written last, so a save that stops half way leaves the old copy whole.
  async function saveCloud() {
    if (stopped || !dirtyCloud) return;
    if (busy) { again = true; return; }
    busy = true; dirtyCloud = false;
    const fresh = [];
    try {
      const m = await readMeta(col);
      if (m && m.savedAt !== base && !attempts.has(m.savedAt)) { stopped = true; onState?.('conflict'); return; }
      const savedAt = Date.now(), all = b64(exportBytes()), next = [];
      for (let i = 0; i < (Math.ceil(all.length / CHUNK) || 1); i++) {
        const part = all.slice(i * CHUNK, (i + 1) * CHUNK), h = hash(part);
        if (written[i]?.h === h) { next.push(written[i]); continue; }
        const name = `kiln-${savedAt.toString(36)}-${i}`;
        fresh.push(name);
        await col.doc(name).set({ b: part });
        next.push({ h, name });
      }
      const parts = next.map((c) => c.name);
      attempts.add(savedAt);
      await col.doc('kiln-meta').set({ savedAt, chunks: parts.length, parts, hash: hash(all), app: 'kiln-0.4.0' });
      const old = names.filter((n) => !parts.includes(n));
      base = savedAt; written = next; names = parts; attempts.clear();
      dirtyLocal = true; saveLocal(); // so the local copy records the cloud version it matches
      for (const n of old) await col.doc(n).delete().catch(() => {});
      onState?.('saved');
    } catch (e) {
      console.warn('[kiln] cloud save failed', e);
      dirtyCloud = true; names = [...new Set([...names, ...fresh])]; // removed after the next good save
      onState?.('local-only', e);
    } finally {
      busy = false;
      if (again) { again = false; saveCloud(); }
    }
  }
  const local = debounced(saveLocal, 800, 5000), remote = debounced(saveCloud, 6000, 30_000);
  const now = () => { local.cancel(); remote.cancel(); return Promise.all([saveLocal(), saveCloud()]); };
  addEventListener('pagehide', now);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') now(); });
  return {
    touch() { dirtyLocal = dirtyCloud = true; local.call(); remote.call(); },
    now,
  };
}
