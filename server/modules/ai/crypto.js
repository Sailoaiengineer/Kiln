// AES-256-GCM for provider API keys at rest. Stored as base64(iv | tag | ciphertext); a fresh 12-byte IV per seal.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export function keyBox(secretHex) {
  if (!/^[0-9a-f]{64}$/i.test(secretHex ?? '')) throw new Error('secretKey must be 64 hex characters (KILN_SECRET_KEY)');
  const key = Buffer.from(secretHex, 'hex');
  return {
    seal(plain) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
    },
    open(blob) {
      const b = Buffer.from(blob, 'base64');
      const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    },
  };
}
