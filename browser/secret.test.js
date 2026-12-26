import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSecret, randomSecret, readStoredSecret, writeStoredSecret, resolveSecret, stripSecretFromDb, SECRET_STORE_KEY } from './secret.js';

const KEY = 'ab'.repeat(32);

function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
  };
}

test('resolveSecret prefers the local copy, then a legacy database secret, then a fresh key', () => {
  assert.deepEqual(resolveSecret({ local: KEY, fromDb: 'cd'.repeat(32) }), { secret: KEY, migrated: false });
  assert.deepEqual(resolveSecret({ local: null, fromDb: KEY }), { secret: KEY, migrated: true });
  const fresh = resolveSecret({ local: 'nope', fromDb: null, random: () => KEY });
  assert.deepEqual(fresh, { secret: KEY, migrated: false });
  assert.equal(isSecret(randomSecret((n) => Uint8Array.from({ length: n }, (_, i) => i))), true);
});

test('the secret is stored locally and stripped from the uploaded database', () => {
  const storage = memoryStorage();
  writeStoredSecret(storage, KEY);
  assert.equal(readStoredSecret(storage), KEY);
  assert.equal(storage.getItem(SECRET_STORE_KEY), KEY);

  const rows = [{ k: 'secret', v: KEY }, { k: 'other', v: 'keep' }];
  const raw = {
    run(sql) {
      if (sql.includes("k = 'secret'")) {
        for (let i = rows.length - 1; i >= 0; i--) if (rows[i].k === 'secret') rows.splice(i, 1);
      }
    },
  };
  stripSecretFromDb(raw);
  assert.deepEqual(rows, [{ k: 'other', v: 'keep' }]);
});
