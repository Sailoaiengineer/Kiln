// node:crypto subset over WebCrypto random + @noble (sync, like Node's).
import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha2.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { gcm } from '@noble/ciphers/aes.js';

export const randomBytes = (n) => { const b = Buffer.alloc(n); crypto.getRandomValues(b); return b; };
export const randomInt = (a, b) => { const [lo, hi] = b === undefined ? [0, a] : [a, b]; const r = new Uint32Array(1); crypto.getRandomValues(r); return lo + (r[0] % (hi - lo)); };
export const randomUUID = () => crypto.randomUUID();
const toBytes = (d, enc) => (typeof d === 'string' ? Buffer.from(d, enc ?? 'utf8') : d);
export function createHash(alg) {
  const h = { sha256, sha1 }[alg];
  if (!h) throw new Error('Unsupported hash ' + alg);
  const parts = [];
  const o = {
    update(d, enc) { parts.push(toBytes(d, enc)); return o; },
    digest(enc) { const out = Buffer.from(h(Buffer.concat(parts.map((p) => Buffer.from(p))))); return enc ? out.toString(enc) : out; },
  };
  return o;
}
export function scrypt(password, salt, keylen, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  const { N = 16384, r = 8, p = 1 } = opts ?? {};
  // Async in the browser too (noble), so the page stays responsive while hashing.
  scryptAsync(toBytes(password), toBytes(salt), { N, r, p, dkLen: keylen }).then((k) => cb(null, Buffer.from(k)), cb);
}
export function timingSafeEqual(a, b) { if (a.length !== b.length) throw new RangeError('Input buffers must have the same byte length'); let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }
// AES-256-GCM: Node streams update/final; noble works on whole messages, so buffer until final().
export function createCipheriv(alg, key, iv) {
  const parts = []; let tag;
  return {
    update(d, enc) { parts.push(toBytes(d, enc)); return Buffer.alloc(0); },
    final() { const out = gcm(key, iv).encrypt(Buffer.concat(parts)); tag = Buffer.from(out.subarray(out.length - 16)); return Buffer.from(out.subarray(0, out.length - 16)); },
    getAuthTag: () => tag,
  };
}
export function createDecipheriv(alg, key, iv) {
  const parts = []; let tag;
  return {
    setAuthTag(t) { tag = t; },
    update(d) { parts.push(toBytes(d)); return Buffer.alloc(0); },
    final() { return Buffer.from(gcm(key, iv).decrypt(Buffer.concat([...parts, tag]))); },
  };
}
export default { randomBytes, randomInt, randomUUID, createHash, scrypt, timingSafeEqual, createCipheriv, createDecipheriv };
