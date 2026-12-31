// Sign-ins and keys that extensions ask VS Code to remember. Encrypted with the operating system's keychain (Electron safeStorage).
// Without a keychain nothing is written, so extensions ask again after a restart instead of a key landing on disk as plain text.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export function createSecrets(file, safeStorage) {
  let cache = null;
  let chain = Promise.resolve();
  const load = async () => (cache ??= await readFile(file, 'utf8').then((s) => new Map(Object.entries(JSON.parse(s))), () => new Map()));
  const queue = (fn) => { const r = chain.then(fn); chain = r.catch(() => {}); return r; };
  const save = async () => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file + '.tmp', JSON.stringify(Object.fromEntries(cache)), { mode: 0o600 });
    await rename(file + '.tmp', file);
  };
  return {
    available: () => safeStorage.isEncryptionAvailable(),
    get: (key) => queue(async () => {
      const v = (await load()).get(key);
      try { return v === undefined ? undefined : safeStorage.decryptString(Buffer.from(v, 'base64')); } catch { return undefined; } // another Windows user or PC
    }),
    set: (key, value) => queue(async () => { (await load()).set(key, safeStorage.encryptString(value).toString('base64')); await save(); }),
    delete: (key) => queue(async () => { if ((await load()).delete(key)) await save(); }),
    keys: () => queue(async () => [...(await load()).keys()]),
  };
}
