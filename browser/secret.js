// The key that seals saved AI keys. It stays in this browser (or app window) and is never written into the
// SQLite file that storage.js uploads to the per-person cloud store.
export const SECRET_STORE_KEY = 'kiln.secret';
const KEY_RE = /^[0-9a-f]{64}$/;

export const isSecret = (v) => typeof v === 'string' && KEY_RE.test(v);

export function randomSecret(randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  return [...randomBytes(32)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function readStoredSecret(storage) {
  try {
    const v = storage?.getItem?.(SECRET_STORE_KEY);
    return isSecret(v) ? v : null;
  } catch {
    return null;
  }
}

export function writeStoredSecret(storage, secret) {
  if (!isSecret(secret)) throw new Error('secret must be 64 hex characters');
  storage.setItem(SECRET_STORE_KEY, secret);
}

// Prefer the local copy. A secret found in an older database is reused once so existing saved keys still open,
// then the caller stores it locally and strips it from the database before the next upload.
export function resolveSecret({ local, fromDb, random = randomSecret } = {}) {
  if (isSecret(local)) return { secret: local, migrated: false };
  if (isSecret(fromDb)) return { secret: fromDb, migrated: true };
  return { secret: random(), migrated: false };
}

export function stripSecretFromDb(raw) {
  try { raw.run("DELETE FROM _app_meta WHERE k = 'secret'"); } catch { /* table missing on a fresh database */ }
}
