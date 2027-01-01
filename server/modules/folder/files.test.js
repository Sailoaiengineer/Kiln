import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse, relative, sep } from 'node:path';
import { locate } from './files.js';

// `kiln C:\notes.txt` links the drive root C:\ (one file only). Its root already ends in a separator, so the "inside root"
// check must not add a second one, or every path there is refused as "Not a valid file name".
test('locate works when the root is a drive root', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-files-'));
  try {
    const root = parse(dir).root;
    assert.ok(root.endsWith(sep));
    const rel = relative(root, join(dir, 'a.txt')).split(sep).join('/');
    const loc = await locate(root, rel);
    assert.equal(loc.abs, join(dir, 'a.txt'));
    assert.equal(loc.st, null);
    await assert.rejects(locate(dir, '../x.txt'), /Not a valid file name/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
