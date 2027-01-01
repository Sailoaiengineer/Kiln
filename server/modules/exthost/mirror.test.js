import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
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
  assert.ok(privatePath('.env.local') && privatePath('a/.env') && privatePath('.git/config') && privatePath('.npmrc') && privatePath('certs/a.pem') && !privatePath('.github/x.yml') && !privatePath('.gitignore'));
  assert.ok(!storable('a:b') && !storable('con.txt') && !storable('x./y') && !storable('..\\x') && storable('src/a b.txt'));
});

test('files that differ only by case do not delete each other', async (t) => {
  const s = await setup(t, { 'A.txt': 'big', 'a.txt': 'small' });
  await s.flush();
  assert.equal(s.doc.get('A.txt'), 'big'); assert.equal(s.doc.get('a.txt'), 'small');
});

test('Windows line endings and a byte order mark stay in the disk file after a Kiln edit', async (t) => {
  const s = await setup(t, {});
  await writeFile(s.at('a.ps1'), '\uFEFFl1\r\nl2\r\n'); await s.flush();
  assert.equal(s.doc.get('a.ps1'), 'l1\nl2\n');
  s.doc.set('a.ps1', 'l1\nX\n'); await s.flush();
  assert.equal(await readFile(s.at('a.ps1'), 'utf8'), '\uFEFFl1\r\nX\r\n');
});

test('renaming the only file, or every file, on disk is a rename and not a lost folder', async (t) => {
  const one = await setup(t, { 'main.py': 'x' });
  await rename(one.at('main.py'), one.at('app.py')); await one.flush(); await one.flush();
  assert.deepEqual([...one.doc.keys()], ['app.py']);
  const all = await setup(t, { 'a.txt': 'one', 'b.txt': 'two' });
  await mkdir(all.at('src')); for (const f of ['a.txt', 'b.txt']) await rename(all.at(f), all.at('src/' + f));
  await all.flush(); await all.flush();
  assert.deepEqual([...all.doc.keys()].sort(), ['src/a.txt', 'src/b.txt']);
});

test('a folder swapped for unrelated files does not empty the project', async (t) => {
  const s = await setup(t, { 'a.txt': 'one', 'b.txt': 'two' });
  await rm(s.at(''), { recursive: true, maxRetries: 5 }); await mkdir(s.at('')); await writeFile(s.at('other.txt'), 'z');
  await s.flush(); await s.flush();
  assert.deepEqual([...s.doc.keys()].sort(), ['a.txt', 'b.txt', 'other.txt']);
});

test('a rename that only changes capitals keeps syncing both ways', { skip: process.platform === 'linux' }, async (t) => {
  const s = await setup(t, { 'readme.md': 'X', 'b.txt': 'b' });
  await rename(s.at('readme.md'), s.at('README.md')); await s.flush(); await s.flush();
  await writeFile(s.at('README.md'), 'Y'); await s.flush();
  assert.equal(s.doc.get('readme.md'), 'Y');
  s.doc.set('readme.md', 'Z'); await s.flush();
  assert.equal(await readFile(s.at('README.md'), 'utf8'), 'Z');
});

test('a file replaced by a folder of the same name, and the reverse', async (t) => {
  const s = await setup(t, { x: 'OLD', 'd/y.txt': 'Y', 'keep.txt': 'k' });
  await rm(s.at('x')); await mkdir(s.at('x')); await writeFile(s.at('x/n.txt'), 'N');
  await rm(s.at('d'), { recursive: true }); await writeFile(s.at('d'), 'FILE');
  for (let i = 0; i < 3; i++) await s.flush();
  assert.deepEqual([...s.doc].sort(), [['d', 'FILE'], ['keep.txt', 'k'], ['x/n.txt', 'N']]);
  assert.deepEqual(s.saved.sort(), [['d/y.txt', 'Y'], ['x', 'OLD']]);
});

test('disk edits still arrive by themselves after a deleted folder was restored', async (t) => {
  const s = await setup(t, { 'a.txt': 'one' });
  await rm(s.at(''), { recursive: true, maxRetries: 5 }); await s.flush();
  await writeFile(s.at('later.txt'), 'late');
  for (let i = 0; i < 60 && !s.doc.has('later.txt'); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.doc.get('later.txt'), 'late');
});

// A sync service like the real one: a Y.Doc, per-path change notices, texts read only when asked. The watcher is a fake that
// the test fires by hand (or never), so each test decides exactly what the mirror hears.
async function live(t, files, { scanEveryMs } = {}) {
  const Y = await import('yjs');
  const { projectFiles, watchProjectFiles } = await import('../../lib/project-files.js');
  const dir = await mkdtemp(join(tmpdir(), 'kiln-mirror-'));
  const ydoc = new Y.Doc(), map = ydoc.getMap('files');
  for (const [p, s] of Object.entries(files)) map.set(p, new Y.Text(s));
  const textReads = [];
  const sync = {
    fileView: async () => {
      const v = projectFiles(ydoc);
      return { size: v.size, keys: () => v.keys(), has: (p) => v.has(p), text: (p) => { textReads.push(p); return v.get(p)?.toString(); } };
    },
    getProjectFiles: async () => { throw new Error('the whole project should not be read'); },
    writeFile: async (_p, path, text) => { ydoc.transact(() => { const y = map.get(path); if (y) { y.delete(0, y.length); y.insert(0, text); } else map.set(path, new Y.Text(text)); }); },
    deleteFile: async (_p, path) => { map.delete(path); },
    onFilesChanged: (_id, fn) => watchProjectFiles(ydoc, fn),
    onDocUpdate: () => { throw new Error('not used when change notices exist'); },
  };
  let fire = null;
  const watch = (_root, _opts, fn) => { fire = fn; return { close() {}, on() {} }; };
  const stateFile = join(dir, 'state.json');
  const m = await createMirror({ root: join(dir, 'p'), stateFile, projectId: 'x', sync, watch, scanEveryMs });
  t.after(async () => { await m.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5 }); });
  await new Promise((r) => setTimeout(r, 20));
  await m.settle(); // the pass some notices asked for while the first one ran
  const at = (p) => join(dir, 'p', p);
  const text = (p) => map.get(p)?.toString();
  const edit = (p, s) => ydoc.transact(() => { const y = map.get(p); y.delete(0, y.length); y.insert(0, s); });
  const fs = await import('node:fs/promises');
  const mtimes = async () => Object.fromEntries(await Promise.all(Object.keys(files).map(async (p) => [p, (await fs.stat(at(p))).mtimeMs])));
  return { m, at, text, edit, map, textReads, stateFile, mtimes, fire: (name) => fire('change', name) };
}

test('a watcher event for one file: only that file is read and synced', async (t) => {
  const s = await live(t, { 'a.txt': 'one', 'b.txt': 'two', 'src/c.txt': 'three' });
  const before = s.m.stats();
  await writeFile(s.at('src/c.txt'), 'changed'); s.fire(join('src', 'c.txt')); // the OS separator, as fs.watch gives it
  await s.m.settle();
  const after = s.m.stats();
  assert.equal(s.text('src/c.txt'), 'changed');
  assert.equal(after.full, before.full, 'no full pass');
  assert.equal(after.paths, 1);
  assert.equal(after.diskReads - before.diskReads, 1);
});

test('a watcher event without a file name runs a full pass', async (t) => {
  const s = await live(t, { 'a.txt': 'one', 'b.txt': 'two' });
  const before = s.m.stats();
  await writeFile(s.at('b.txt'), 'changed'); s.fire(null);
  await s.m.settle();
  assert.equal(s.m.stats().full, before.full + 1);
  assert.equal(s.text('b.txt'), 'changed');
});

test('a Kiln edit to one file writes only that file and reads no other text', async (t) => {
  const s = await live(t, { 'a.txt': 'one', 'b.txt': 'two', 'c.txt': 'three' });
  const times = await s.mtimes(), before = s.m.stats();
  s.textReads.length = 0;
  s.edit('b.txt', 'typed');
  await s.m.settle();
  const after = s.m.stats();
  assert.equal(await readFile(s.at('b.txt'), 'utf8'), 'typed');
  assert.equal(after.full, before.full, 'no full pass');
  assert.equal(after.diskWrites - before.diskWrites, 1);
  assert.deepEqual([...new Set(s.textReads)], ['b.txt'], 'no other doc text was read');
  const now = await s.mtimes();
  assert.equal(now['a.txt'], times['a.txt']); assert.equal(now['c.txt'], times['c.txt']);
});

test('the state file is not written again when nothing changed', async (t) => {
  const s = await live(t, { 'a.txt': 'one' });
  const { mtimeMs } = await (await import('node:fs/promises')).stat(s.stateFile);
  const before = s.m.stats();
  await s.m.flush(); s.fire('a.txt'); await s.m.settle();
  assert.equal(s.m.stats().stateWrites, before.stateWrites);
  assert.equal((await (await import('node:fs/promises')).stat(s.stateFile)).mtimeMs, mtimeMs);
  s.edit('a.txt', 'two'); await s.m.settle();
  assert.equal(s.m.stats().stateWrites, before.stateWrites + 1);
});

test('the periodic scan catches a disk change the watcher never reported', async (t) => {
  const s = await live(t, { 'a.txt': 'one', 'b.txt': 'two' }, { scanEveryMs: 50 });
  await writeFile(s.at('a.txt'), 'missed'); await writeFile(s.at('new.txt'), 'new'); // no fire(): the watcher missed both
  for (let i = 0; i < 100 && (s.text('a.txt') !== 'missed' || s.text('new.txt') !== 'new'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.text('a.txt'), 'missed'); assert.equal(s.text('new.txt'), 'new');
  await rm(s.at('b.txt')); // a delete is seen by the scan too, and still needs two passes
  for (let i = 0; i < 100 && s.map.has('b.txt'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.map.has('b.txt'), false);
});

test('incremental passes keep the merge rules: conflicts, deletes, folder events', async (t) => {
  const s = await live(t, { 'a.txt': 'one', 'd/x.txt': 'x', 'd/y.txt': 'y' });
  s.edit('a.txt', 'mine'); await writeFile(s.at('a.txt'), 'theirs'); s.fire('a.txt'); await s.m.settle();
  assert.equal(s.text('a.txt'), 'mine'); assert.equal(await readFile(s.at('a.txt'), 'utf8'), 'mine');
  await rm(s.at('d'), { recursive: true }); s.fire('d'); await s.m.settle();
  assert.equal(s.map.has('d/x.txt'), true, 'one pass is not enough for a delete');
  await new Promise((r) => setTimeout(r, 250)); await s.m.settle();
  assert.equal(s.map.has('d/x.txt'), false); assert.equal(s.map.has('d/y.txt'), false);
  s.map.delete('a.txt'); await s.m.settle();
  assert.equal(existsSync(s.at('a.txt')), false, 'a Kiln delete removes the disk file');
});

test('a linked folder inside the mirror is never read into the project or written through', async (t) => {
  const { symlink } = await import('node:fs/promises');
  const s = await setup(t, { 'a.txt': 'one' });
  const outside = await mkdtemp(join(tmpdir(), 'kiln-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'secret.txt'), 'private');
  await symlink(outside, s.at('link'), process.platform === 'win32' ? 'junction' : 'dir');
  s.doc.set('link/new.txt', 'from the doc'); await s.flush();
  assert.equal(existsSync(join(outside, 'new.txt')), false, 'nothing is written outside the mirror');
  assert.equal(s.doc.has('link/secret.txt'), false, 'nothing outside the mirror enters the project');
  assert.equal(s.doc.get('link/new.txt'), 'from the doc', 'the doc keeps its file');
});
