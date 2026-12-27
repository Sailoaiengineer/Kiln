import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot } from './helpers.js';

test('static files: hashed assets are compressed and cached for good, the page is revalidated, a missing asset is a 404', async () => {
  const distDir = mkdtempSync(join(tmpdir(), 'kiln-dist-'));
  mkdirSync(join(distDir, 'assets'));
  writeFileSync(join(distDir, 'index.html'), '<!DOCTYPE html>app');
  writeFileSync(join(distDir, 'assets', 'main-abc.js'), 'x();'.repeat(1000));
  const t = await boot({ distDir });
  try {
    const js = await fetch(t.base + '/assets/main-abc.js');
    assert.equal(js.headers.get('content-encoding'), 'gzip');
    assert.match(js.headers.get('cache-control'), /immutable/);
    assert.equal(await js.text(), 'x();'.repeat(1000));
    const plain = await fetch(t.base + '/assets/main-abc.js', { headers: { 'accept-encoding': 'identity' } });
    assert.equal(plain.headers.get('content-encoding'), null);
    const page = await fetch(t.base + '/anything');
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    assert.match(await page.text(), /app/);
    assert.equal((await fetch(t.base + '/assets/old-build.js')).status, 404);
  } finally { await t.close(); }
});
