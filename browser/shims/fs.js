// In-memory file system for the few files the server writes (3D assets, dev secret). host.js persists it with the database.
import { Buffer } from 'buffer';
export const files = new Map(); // path -> Buffer
const dirs = new Set(['/']);
const norm = (p) => '/' + String(p).replace(/\\/g, '/').split('/').filter((s) => s && s !== '.').join('/');
const enoent = (p) => Object.assign(new Error(`ENOENT: no such file or directory, '${p}'`), { code: 'ENOENT' });
export const existsSync = (p) => files.has(norm(p)) || dirs.has(norm(p));
export const readFileSync = (p, enc) => { const b = files.get(norm(p)); if (!b) throw enoent(p); return enc ? b.toString(enc) : b; };
export const writeFileSync = (p, d) => { files.set(norm(p), Buffer.from(d)); };
export const mkdirSync = (p) => { dirs.add(norm(p)); };
export const statSync = (p) => { const b = files.get(norm(p)); if (!b && !dirs.has(norm(p))) throw enoent(p); return { size: b?.length ?? 0, isFile: () => !!b, isDirectory: () => !b, mtimeMs: Date.now() }; };
export const realpathSync = (p) => norm(p);
export const createReadStream = (p) => ({ __file: norm(p) });
export const promises = {
  mkdir: async (p) => mkdirSync(p),
  readdir: async (p) => { const d = norm(p) + '/'; return [...files.keys()].filter((k) => k.startsWith(d) && !k.slice(d.length).includes('/')).map((k) => k.slice(d.length)); },
  rm: async (p) => { files.delete(norm(p)); },
  stat: async (p) => statSync(p),
  writeFile: async (p, d) => writeFileSync(p, d),
  readFile: async (p, enc) => readFileSync(p, enc),
};
export const { mkdir, readdir, rm, stat, writeFile, readFile } = promises;
export default { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, realpathSync, createReadStream, promises };
