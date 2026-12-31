import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecrets } from '../secrets.js';

const vault = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from([...s].reverse().join('')), decryptString: (b) => { const s = [...b.toString()].reverse().join(''); if (s.startsWith('?')) throw new Error('wrong user'); return s; } };

test('secrets survive a restart, never touch the disk as plain text, and can be deleted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-secrets-')), file = join(dir, 'x', 'secrets.json');
  try {
    const a = createSecrets(file, vault);
    await Promise.all([a.set('k1', 'token-one'), a.set('k2', 'token-two'), a.set('__proto__', 'odd'), a.set('bad', '?x')]);
    assert.doesNotMatch(await readFile(file, 'utf8'), /token/);
    const b = createSecrets(file, vault);
    assert.equal(await b.get('k1'), 'token-one');
    assert.equal(await b.get('bad'), undefined, 'a secret that cannot be decrypted counts as missing');
    await b.delete('k1');
    assert.deepEqual((await createSecrets(file, vault).keys()).filter((k) => k[0] === 'k'), ['k2']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
