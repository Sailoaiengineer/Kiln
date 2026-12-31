import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMirror, privatePath, storable } from './mirror.js';

async function setup(t, files) {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-mirror-'));
  const doc = new Map(Object.entries(files)), saved = [];
  const sync = {
    getProjectFiles: async () => new Map(doc), writeFile: async (_p, path, text) => { doc.set(path, text); },
    deleteFile: async (_p, path) => { doc.delete(path); }, onDocUpdate: () => () => {},
  };
  const open = () => createMirror({ root: join(dir, 'p'), stateFile: join(dir, 'state.json'), projectId: 'x', sync, saveVersion: (p, s) => saved.push([p, s]) });
  let m = await open();
  t.after(async () => { await m.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5 }); });
  const at = (p) => join(dir, 'p', p);
  return { doc, saved, at, flush: () => m.flush(), reopen: async () => { await m.close(); return async () => { m = await open(); }; } };
}

test('edits, new files and deletes go both ways', async (t) => {
  const s = await setup(t, { 'a.txt': 'one', 'src/b.txt': 'two' });
  assert.equal(await readFile(s.at('src/b.txt'), 'utf8'), 'two');
  s.doc.set('a.txt', 'doc edit'); await s.flush();
  assert.equal(await readFile(s.at('a.txt'), 'utf8'), 'doc edit');
  await writeFile(s.at('a.txt'), 'disk\r\nedit'); await writeFile(s.at('new.txt'), 'n'); await s.flush();
  assert.equal(s.doc.get('a.txt'), 'disk\nedit'); assert.equal(s.doc.get('new.txt'), 'n');
  s.doc.delete('new.txt'); await rm(s.at('src/b.txt')); await s.flush();
  assert.equal(s.doc.has('src/b.txt'), true, 'one pass is not enough: the file may be mid-save');
  await s.flush();
  assert.equal(existsSync(s.at('new.txt')), false); assert.equal(s.doc.has('src/b.txt'), false);
  assert.deepEqual(s.saved, [['src/b.txt', 'two']], 'a file deleted on disk is kept in Version History');
});

test('both sides changed: the doc wins and the disk text is kept in Version History', async (t) => {
  const s = await setup(t, { 'a.txt': 'one' });
  s.doc.set('a.txt', 'mine'); await writeFile(s.at('a.txt'), 'theirs'); await s.flush();
  assert.equal(s.doc.get('a.txt'), 'mine'); assert.equal(await readFile(s.at('a.txt'), 'utf8'), 'mine');
  assert.deepEqual(s.saved, [['a.txt', 'theirs']]);
  s.doc.delete('a.txt'); await writeFile(s.at('a.txt'), 'still used'); await s.flush();
  assert.equal(s.doc.get('a.txt'), 'still used', 'an edit beats a delete');
});

test('a deleted folder is restored and never empties the project', async (t) => {
  const s = await setup(t, { 'a.txt': 'one', 'b/c.txt': 'two' });
  await rm(s.at(''), { recursive: true, maxRetries: 5 }); await s.flush();
  assert.equal(s.doc.size, 2); assert.equal(await readFile(s.at('b/c.txt'), 'utf8'), 'two');
});

test('changes made while Kiln was closed are picked up', async (t) => {
  const s = await setup(t, { 'a.txt': 'one', 'b.txt': 'two' });
  const open = await s.reopen();
  await writeFile(s.at('a.txt'), 'later'); s.doc.delete('b.txt'); await open();
  assert.equal(s.doc.get('a.txt'), 'later'); assert.equal(existsSync(s.at('b.txt')), false); assert.equal(s.doc.has('b.txt'), false);
});

test('secrets, dependencies and binaries stay out of the shared project', async (t) => {
  const s = await setup(t, { 'a.txt': 'one' });
  await mkdir(s.at('node_modules/x'), { recursive: true }); await mkdir(s.at('.claude'));
  await writeFile(s.at('node_modules/x/i.js'), '1'); await writeFile(s.at('.claude/settings.local.json'), '{}');
  await writeFile(s.at('.env'), 'KEY=1'); await writeFile(s.at('pic.png'), Buffer.from([1, 0, 2])); await s.flush();
  assert.deepEqual([...s.doc.keys()], ['a.txt']);
  await writeFile(s.at('a.txt'), Buffer.from([0, 1])); await s.flush();
  assert.equal(s.doc.get('a.txt'), 'one', 'a file that turned binary is left alone, not deleted');
});

test('names: private and unsafe paths', () => {
  assert.ok(privatePath('.env.local') && privatePath('a/.env') && privatePath('.git/config') && !privatePath('.github/x.yml') && !privatePath('.gitignore'));
  assert.ok(!storable('a:b') && !storable('con.txt') && !storable('x./y') && storable('src/a b.txt'));
});

test('files that differ only by case do not delete each other', async (t) => {
  const s = await setup(t, { 'A.txt': 'big', 'a.txt': 'small' });
  await s.flush();
  assert.equal(s.doc.get('A.txt'), 'big'); assert.equal(s.doc.get('a.txt'), 'small');
});
