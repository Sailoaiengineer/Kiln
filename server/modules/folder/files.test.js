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

test('removeText deletes only a file stored under exactly that name', async () => {
  const { writeFile, readdir: ls } = await import('node:fs/promises');
  const { removeText, storedAs } = await import('./files.js');
  const root = await mkdtemp(join(tmpdir(), 'kiln-files-'));
  try {
    await writeFile(join(root, 'a.txt'), 'x');
    assert.equal(await storedAs(join(root, 'a.txt')), true);
    // Windows and macOS would open a.txt for these names; the folder lists neither, so neither may delete it.
    assert.equal(await storedAs(join(root, 'A.txt')), false);
    assert.equal(await storedAs(join(root, 'a.txt.')), false);
    assert.equal(await removeText(root, 'A.txt'), false);
    assert.deepEqual(await ls(root), ['a.txt']);
    assert.equal(await removeText(root, 'a.txt'), true);
    assert.deepEqual(await ls(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('on Windows, names it cannot store are refused before the disk is touched', async () => {
  const { windowsName } = await import('./files.js');
  for (const bad of ['a:b.txt', 'notes.', 'notes ', 'CON', 'nul.txt', 'dir/com1.js', 'x?.txt']) {
    assert.equal(windowsName(bad), false, bad);
    await assert.rejects(locate('C:\\root', bad, true), /Windows cannot store/);
  }
  for (const ok of ['a.txt', 'console.log', 'src/null.js', 'My File (2).md']) assert.equal(windowsName(ok), true, ok);
});
