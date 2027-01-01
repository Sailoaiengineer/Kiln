import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir as osTmp } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot, makeUser, addMember } from '../../test/helpers.js';
import { makeUser as makeUserIn } from '../../test/fixtures.js';
import { createApp } from '../../app.js';
import * as Y from 'yjs';
import { projectFiles } from '../../lib/project-files.js';
import { canon, copyNameFor, locate, pictureType, readDisk, sha } from './files.js';

const until = async (fn, ms = 4000) => {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 25));
  }
};

// A booted app with the desktop's local flag on, one signed-in user and a real temp folder.
async function setup() {
  const h = await boot({ folderLocal: true });
  const { user, token } = makeUser(h.ctx.db);
  const dir = mkdtempSync(join(tmpdir(), 'kiln-folder-'));
  const at = (rel) => join(dir, rel);
  const stop = async () => { await h.close(); rmSync(dir, { recursive: true, force: true }); };
  return { ...h, user, token, dir, at, stop };
}
const docFiles = (h, projectId) => h.ctx.services.sync.getProjectFiles(projectId);
// Save as the page does: the active file's path and the hash of its text.
const saveNow = async (h, projectId, path) => {
  const text = (await docFiles(h, projectId)).get(path);
  return h.api('POST', `/api/folder/${projectId}/save`, { path, sha: sha(canon(text)) }, h.token);
};

const read = (p) => readFileSync(p, 'utf8');

test('open loads text files and never touches the skipped ones', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('a.txt'), 'hello\n');
    mkdirSync(h.at('sub'));
    writeFileSync(h.at('sub/b.js'), 'x = 1\n');
    writeFileSync(h.at('pic.bin'), Buffer.from([1, 0, 2]));
    writeFileSync(h.at('big.txt'), 'a'.repeat(1_000_001));
    mkdirSync(h.at('.git'));
    writeFileSync(h.at('.git/config'), '[core]\n');
    mkdirSync(h.at('node_modules'));
    writeFileSync(h.at('node_modules/x.js'), 'y\n');
    const { projectId, path } = await h.ctx.services.folder.open(h.user, h.dir);
    assert.deepEqual([...(await docFiles(h, projectId)).keys()].sort(), ['a.txt', 'sub/b.js']);
    assert.equal(path, await realpath(h.dir));
    for (const rel of ['pic.bin', 'big.txt', '.git/config', 'node_modules/x.js']) assert.ok(existsSync(h.at(rel)), rel);
  } finally { await h.stop(); }
});

test('Kiln edits are written back with mode and CRLF kept, and an unchanged file is not rewritten', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('win.txt'), 'one\r\ntwo\r\n');
    chmodSync(h.at('win.txt'), 0o640);
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    const ino = statSync(h.at('win.txt')).ino;
    assert.equal((await saveNow(h, projectId, 'win.txt')).data.ok, true);
    assert.equal(statSync(h.at('win.txt')).ino, ino, 'no rewrite when nothing changed');
    await h.ctx.services.sync.writeFile(projectId, 'win.txt', 'one\ntwo\nthree\n');
    const res = await saveNow(h, projectId, 'win.txt');
    assert.equal(res.data.ok, true);
    assert.equal(read(h.at('win.txt')), 'one\r\ntwo\r\nthree\r\n');
    if (process.platform !== 'win32') assert.equal(statSync(h.at('win.txt')).mode & 0o777, 0o640); // Windows has no POSIX mode bits
  } finally { await h.stop(); }
});

test('a change made by another program shows up in Kiln', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('notes.txt'), 'before\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    writeFileSync(h.at('notes.txt'), 'changed outside\n');
    writeFileSync(h.at('new.txt'), 'brand new\n');
    await until(async () => (await docFiles(h, projectId)).get('notes.txt') === 'changed outside\n' && (await docFiles(h, projectId)).get('new.txt') === 'brand new\n');
  } finally { await h.stop(); }
});

test('changed in Kiln and on disk: Kiln keeps its version as a copy and the disk version stays', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('both.txt'), 'original\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    await h.ctx.services.sync.writeFile(projectId, 'both.txt', 'from Kiln\n');
    writeFileSync(h.at('both.txt'), 'from disk\n');
    const res = await saveNow(h, projectId, 'both.txt');
    assert.equal(res.data.ok, true);
    assert.equal(read(h.at('both.txt')), 'from disk\n');
    assert.equal(read(h.at('both (Kiln copy).txt')), 'from Kiln\n');
    const files = await docFiles(h, projectId);
    assert.equal(files.get('both.txt'), 'from disk\n');
    assert.equal(files.get('both (Kiln copy).txt'), 'from Kiln\n');
    assert.ok(res.data.notices.some((n) => n.includes('both (Kiln copy).txt')), 'the copy is reported');
  } finally { await h.stop(); }
});

test('Kiln never overwrites a binary file on disk: its text becomes a copy', async () => {
  const h = await setup();
  try {
    const bin = Buffer.from([0, 159, 146, 150]);
    writeFileSync(h.at('data.bin'), bin);
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    await h.ctx.services.sync.writeFile(projectId, 'data.bin', 'text typed in Kiln\n');
    await saveNow(h, projectId, 'data.bin');
    assert.deepEqual(readFileSync(h.at('data.bin')), bin);
    assert.equal(read(h.at('data (Kiln copy).bin')), 'text typed in Kiln\n');
  } finally { await h.stop(); }
});

test('deleting in Kiln deletes the real file only when it still matches what Kiln saw', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('gone.txt'), 'bye\n');
    writeFileSync(h.at('keep.txt'), 'kept\n');
    writeFileSync(h.at('other.txt'), 'stays\n'); // the file open in the editor
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    await h.ctx.services.sync.deleteFile(projectId, 'gone.txt');
    await h.ctx.services.sync.deleteFile(projectId, 'keep.txt');
    writeFileSync(h.at('keep.txt'), 'changed outside\n'); // disk moved on: Kiln must not delete it
    const res = await saveNow(h, projectId, 'other.txt');
    assert.equal(res.data.ok, true);
    assert.equal(existsSync(h.at('gone.txt')), false);
    assert.equal(read(h.at('keep.txt')), 'changed outside\n');
    assert.equal((await docFiles(h, projectId)).get('keep.txt'), 'changed outside\n');
  } finally { await h.stop(); }
});

test('rename in Kiln moves the real file', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('old.txt'), 'same text\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    await h.ctx.services.sync.deleteFile(projectId, 'old.txt');
    await h.ctx.services.sync.writeFile(projectId, 'new.txt', 'same text\n');
    assert.equal((await saveNow(h, projectId, 'new.txt')).data.ok, true);
    assert.equal(existsSync(h.at('old.txt')), false);
    assert.equal(read(h.at('new.txt')), 'same text\n');
  } finally { await h.stop(); }
});

test('a symlink inside the folder is never followed, so nothing outside is written', { skip: process.platform === 'win32' && 'symlinkSync needs Developer Mode or admin on Windows' }, async () => {
  const h = await setup();
  const outside = mkdtempSync(join(tmpdir(), 'kiln-outside-'));
  try {
    symlinkSync(outside, h.at('link'));
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    await h.ctx.services.sync.writeFile(projectId, 'link/evil.txt', 'escape\n');
    const res = await saveNow(h, projectId, 'link/evil.txt');
    assert.equal(res.data.ok, false);
    assert.ok(res.data.errors.some((e) => e.path === 'link/evil.txt' && /link/.test(e.message)));
    assert.equal(existsSync(join(outside, 'evil.txt')), false);
    assert.equal(lstatSync(h.at('link')).isSymbolicLink(), true);
  } finally { rmSync(outside, { recursive: true, force: true }); await h.stop(); }
});

test('a write that fails is reported, never as saved', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('huge.txt'), 'small\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    await h.ctx.services.sync.writeFile(projectId, 'huge.txt', 'x'.repeat(1_000_001));
    const res = await saveNow(h, projectId, 'huge.txt');
    assert.equal(res.data.ok, false);
    assert.match(res.data.errors[0].message, /1 MB/);
    assert.equal(read(h.at('huge.txt')), 'small\n');
  } finally { await h.stop(); }
});

test('copy names do not overwrite an existing copy', async () => {
  const h = await setup();
  try {
    mkdirSync(h.at('d'));
    writeFileSync(h.at('d/a.txt'), 'x');
    writeFileSync(h.at('d/a (Kiln copy).txt'), 'y');
    assert.equal(await copyNameFor(h.dir, 'd/a.txt'), 'd/a (Kiln copy 2).txt');
    assert.equal(await copyNameFor(h.dir, 'd/README'), 'd/README (Kiln copy)');
  } finally { await h.stop(); }
});

test('locate refuses a path through a link', { skip: process.platform === 'win32' && 'symlinkSync needs Developer Mode or admin on Windows' }, async () => {
  const h = await setup();
  const outside = mkdtempSync(join(tmpdir(), 'kiln-outside-'));
  try {
    symlinkSync(outside, h.at('out'));
    assert.deepEqual(await locate(h.dir, 'out/x.txt'), { skip: 'symlink' });
    await assert.rejects(locate(h.dir, '../x.txt'), /Not a valid file name/);
  } finally { rmSync(outside, { recursive: true, force: true }); await h.stop(); }
});

test('the endpoint and the service exist only with the desktop local flag', async () => {
  const h = await boot({});
  try {
    const { token } = makeUser(h.ctx.db);
    assert.equal((await h.api('POST', '/api/folder/open', { path: tmpdir() }, token)).status, 404);
    await assert.rejects(h.ctx.services.folder.open({ id: 'u' }, tmpdir()), /desktop app/);
  } finally { await h.close(); }
});

test('only the owner of a folder link sees it, and open needs a real folder', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('a.txt'), 'a\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    assert.equal((await h.api('GET', `/api/folder/${projectId}`, undefined, h.token)).status, 200);
    const other = makeUser(h.ctx.db, 'Guest');
    addMember(h.ctx.db, projectId, other.user.id, 'Editor');
    assert.equal((await h.api('GET', `/api/folder/${projectId}`, undefined, other.token)).status, 404);
    assert.equal((await h.api('POST', '/api/folder/open', { path: 'relative/path' }, h.token)).status, 400);
    assert.equal((await h.api('POST', '/api/folder/open', { path: join(h.dir, 'missing') }, h.token)).status, 400);
  } finally { await h.stop(); }
});

test('opening the same folder again reuses its project and writes pending Kiln edits', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('a.txt'), 'one\n');
    const first = await h.ctx.services.folder.open(h.user, h.dir);
    await h.ctx.services.sync.writeFile(first.projectId, 'a.txt', 'two\n');
    const again = await h.ctx.services.folder.open(h.user, h.dir);
    assert.equal(again.projectId, first.projectId);
    assert.equal((await docFiles(h, again.projectId)).get('a.txt'), 'two\n');
    assert.equal(read(h.at('a.txt')), 'two\n', 'the pass that runs on open writes the edit that was still pending');
  } finally { await h.stop(); }
});

// ---- round 2 ----

// A real database file, so a second app can start on the same data. Its own temp folders, removed at the end.
function fileApp(dbDir) {
  return createApp({ dbPath: join(dbDir, 'kiln.db'), dataDir: join(dbDir, 'data'), log: () => {}, folderLocal: true });
}
const docKeysOf = async (app, projectId) => [...(await app.ctx.services.sync.getProjectFiles(projectId)).keys()].sort();

test('after a restart with the document gone, real files are loaded and never deleted', async () => {
  const dbDir = mkdtempSync(join(osTmp(), 'kiln-folder-db-'));
  const dir = mkdtempSync(join(osTmp(), 'kiln-folder-'));
  let app2;
  try {
    writeFileSync(join(dir, 'a.txt'), 'alpha\n');
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'sub/b.txt'), 'beta\n');
    const app1 = await fileApp(dbDir);
    const { user } = makeUserIn(app1.ctx.db, 'Crash');
    const { projectId } = await app1.ctx.services.folder.open(user, dir);
    await app1.close(); // the hashes are on disk now
    const db = new DatabaseSync(join(dbDir, 'kiln.db'));
    db.prepare('DELETE FROM yjs_docs WHERE name = ?').run(`project:${projectId}`); // the document was never persisted
    db.close();
    app2 = await fileApp(dbDir);
    await until(async () => (await docKeysOf(app2, projectId)).join() === 'a.txt,sub/b.txt');
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'alpha\n');
    assert.equal(readFileSync(join(dir, 'sub/b.txt'), 'utf8'), 'beta\n');
  } finally {
    await app2?.close();
    rmSync(dbDir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a folder is watched only after its project is opened or edited', async () => {
  const dbDir = mkdtempSync(join(osTmp(), 'kiln-folder-db-'));
  const dir = mkdtempSync(join(osTmp(), 'kiln-folder-'));
  let app2;
  try {
    writeFileSync(join(dir, 'a.txt'), 'alpha\n');
    const app1 = await fileApp(dbDir);
    const { user } = makeUserIn(app1.ctx.db, 'Idle');
    const { projectId } = await app1.ctx.services.folder.open(user, dir);
    await app1.close();
    app2 = await fileApp(dbDir);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(app2.ctx.services.folder.active(), []);
    await app2.ctx.services.sync.getProjectFiles(projectId); // the document is opened
    await until(() => app2.ctx.services.folder.active().includes(projectId));
  } finally {
    await app2?.close();
    rmSync(dbDir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Untitled tabs are never written, loaded or deleted; Save As writes the named file', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('Untitled-2'), 'on disk already\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    assert.deepEqual([...(await docFiles(h, projectId)).keys()], [], 'a disk file named Untitled-N is not loaded');
    await h.ctx.services.sync.writeFile(projectId, 'Untitled-1', 'typed, not saved\n');
    await h.ctx.services.sync.writeFile(projectId, 'readme.txt', 'named\n');
    assert.equal((await saveNow(h, projectId, 'readme.txt')).data.ok, true);
    assert.equal(existsSync(h.at('Untitled-1')), false, 'an unnamed tab is not written');
    assert.equal(read(h.at('Untitled-2')), 'on disk already\n');
    // Save As: the rename writes the named file and nothing under the old name.
    await h.ctx.services.sync.deleteFile(projectId, 'Untitled-1');
    await h.ctx.services.sync.writeFile(projectId, 'notes.txt', 'typed, not saved\n');
    assert.equal((await saveNow(h, projectId, 'notes.txt')).data.ok, true);
    assert.equal(read(h.at('notes.txt')), 'typed, not saved\n');
    assert.equal(existsSync(h.at('Untitled-1')), false);
  } finally { await h.stop(); }
});

test('Save waits until the document has the text it was asked to save', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('a.txt'), 'one\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    setTimeout(() => h.ctx.services.sync.writeFile(projectId, 'a.txt', 'two\n'), 300);
    const res = await h.api('POST', `/api/folder/${projectId}/save`, { path: 'a.txt', sha: sha('two\n') }, h.token);
    assert.equal(res.data.ok, true);
    assert.equal(read(h.at('a.txt')), 'two\n', 'ok is only said once the disk has the text');
    const never = await h.api('POST', `/api/folder/${projectId}/save`, { path: 'a.txt', sha: sha('never typed\n') }, h.token);
    assert.equal(never.data.ok, false);
    assert.equal(never.data.errors[0].path, 'a.txt');
  } finally { await h.stop(); }
});

test('a folder that is gone is not recreated, and its text stays in Kiln', async () => {
  const h = await setup();
  const moved = `${h.dir}-moved`;
  try {
    writeFileSync(h.at('a.txt'), 'one\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    renameSync(h.dir, moved); // an unplugged drive
    await h.ctx.services.sync.writeFile(projectId, 'a.txt', 'two\n');
    const res = await saveNow(h, projectId, 'a.txt');
    assert.equal(res.data.ok, false);
    assert.equal(existsSync(h.dir), false, 'the folder is not made again');
    assert.equal((await docFiles(h, projectId)).get('a.txt'), 'two\n');
  } finally { rmSync(moved, { recursive: true, force: true }); await h.stop(); }
});

test('a folder that looks empty does not drop the files Kiln holds', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('a.txt'), 'one\n');
    writeFileSync(h.at('b.txt'), 'two\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    rmSync(h.at('a.txt'));
    rmSync(h.at('b.txt'));
    const res = await saveNow(h, projectId, 'a.txt');
    assert.equal(res.data.ok, false);
    assert.match(res.data.errors[0].message, /empty/);
    assert.deepEqual([...(await docFiles(h, projectId)).keys()].sort(), ['a.txt', 'b.txt']);
  } finally { await h.stop(); }
});

test('the home folder and a drive root are refused, and the walk stops at 2000 files', async () => {
  const h = await setup();
  try {
    await assert.rejects(h.ctx.services.folder.open(h.user, '/'), /inside/);
    await assert.rejects(h.ctx.services.folder.open(h.user, homedir()), /inside/);
    for (let i = 0; i < 2100; i++) writeFileSync(h.at(`f${i}.txt`), 'x');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    assert.equal((await docFiles(h, projectId)).size, 2000);
    const { scanFolder } = await import('./files.js');
    const scan = await scanFolder(h.dir);
    assert.equal(scan.paths.length, 2000);
    assert.equal(scan.more, true);
  } finally { await h.stop(); }
});

test('the 1 MB limit counts bytes, not characters', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('a.txt'), 'x\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    await h.ctx.services.sync.writeFile(projectId, 'a.txt', 'é'.repeat(600_000)); // 600 000 characters, 1.2 MB
    const res = await saveNow(h, projectId, 'a.txt');
    assert.equal(res.data.ok, false);
    assert.match(res.data.errors[0].message, /1 MB/);
    assert.equal(read(h.at('a.txt')), 'x\n');
  } finally { await h.stop(); }
});

test('after a save, Kiln\'s own copy is stored before the agreed hash, so a crash cannot bring old text back', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('a.txt'), 'old\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    const stored = () => {
      const row = h.ctx.db.prepare('SELECT state FROM yjs_docs WHERE name = ?').get(`project:${projectId}`);
      const doc = new Y.Doc();
      if (row) Y.applyUpdate(doc, row.state);
      return projectFiles(doc).get('a.txt')?.toString();
    };
    assert.equal(stored(), 'old\n');
    await h.ctx.services.sync.writeFile(projectId, 'a.txt', 'new\n');
    assert.equal((await saveNow(h, projectId, 'a.txt')).data.ok, true);
    assert.equal(read(h.at('a.txt')), 'new\n');
    assert.equal(stored(), 'new\n');
    assert.equal(h.ctx.db.prepare('SELECT sha FROM folder_files WHERE project_id = ? AND path = ?').get(projectId, 'a.txt').sha, sha('new\n'));
  } finally { await h.stop(); }
});

test('a file in the home folder opens alone: no other file is loaded, copied, changed or removed', async () => {
  const h = await setup();
  const realHome = process.env.HOME;
  try {
    process.env.HOME = h.dir;
    writeFileSync(h.at('notes.txt'), 'mine\n');
    writeFileSync(h.at('secret.txt'), 'private\n');
    writeFileSync(h.at('photo.bin'), Buffer.from([0, 1, 2]));
    mkdirSync(h.at('Documents'));
    writeFileSync(h.at('Documents/x.txt'), 'x\n');
    const folder = h.ctx.services.folder;
    await assert.rejects(folder.open(h.user, h.dir), /inside your home folder/);
    for (const bad of ['../x', '.git/config', 7]) await assert.rejects(folder.open(h.user, h.dir, bad), /inside your home folder/);
    const { projectId, name } = await folder.open(h.user, h.dir, 'notes.txt');
    assert.equal(name, 'Home');
    assert.deepEqual([...(await docFiles(h, projectId)).keys()], ['notes.txt']);
    assert.deepEqual((await folder.binariesFor(projectId, new Set())).files, []);
    await h.ctx.services.sync.writeFile(projectId, 'notes.txt', 'mine, edited\n');
    assert.equal((await saveNow(h, projectId, 'notes.txt')).data.ok, true);
    assert.equal(read(h.at('notes.txt')), 'mine, edited\n');
    writeFileSync(h.at('secret.txt'), 'changed by another program\n');
    writeFileSync(h.at('notes.txt'), 'changed outside\n');
    await until(async () => (await docFiles(h, projectId)).get('notes.txt') === 'changed outside\n');
    assert.deepEqual([...(await docFiles(h, projectId)).keys()], ['notes.txt'], 'the other file stays out');
    const again = await folder.open(h.user, h.dir, 'Documents/x.txt');
    assert.equal(again.projectId, projectId);
    assert.deepEqual([...(await docFiles(h, projectId)).keys()].sort(), ['Documents/x.txt', 'notes.txt']);
    assert.equal(read(h.at('secret.txt')), 'changed by another program\n');
  } finally { process.env.HOME = realHome; await h.stop(); }
});

test('pictureType: picture names only, by extension, any case', () => {
  assert.equal(pictureType('a/b.PNG'), 'image/png');
  assert.equal(pictureType('x.jpeg'), 'image/jpeg');
  assert.equal(pictureType('x.svg'), null, 'SVG is edited as text');
  assert.equal(pictureType('x.txt'), null);
  assert.equal(pictureType('png'), null);
  assert.equal(pictureType('constructor'), null);
});

test('pictures and other non-text files are listed, never loaded as text', async () => {
  const h = await setup();
  try {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]); // has NUL bytes: binary, but a picture by name
    writeFileSync(h.at('chart.png'), png);
    writeFileSync(h.at('logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>\n');
    writeFileSync(h.at('data.zip'), Buffer.from([0x50, 0x4b, 0, 3]));
    writeFileSync(h.at('big.bin'), Buffer.alloc(2_000_000, 1).fill(0, 0, 1)); // over 1 MB and binary (a NUL byte): listed after a sniff, not read whole
    writeFileSync(h.at('big.txt'), 'a'.repeat(1_000_001)); // over 1 MB and text: still left out
    writeFileSync(h.at('latin.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9])); // not UTF-8: listed as other
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    assert.deepEqual([...(await docFiles(h, projectId)).keys()], ['logo.svg'], 'SVG stays a text file');
    const res = await h.api('GET', `/api/folder/${projectId}`, undefined, h.token);
    const kinds = Object.fromEntries(res.data.files.map((f) => [f.path, f.kind]));
    assert.deepEqual(kinds, { 'chart.png': 'picture', 'data.zip': 'file', 'big.bin': 'file', 'latin.txt': 'file' });
    assert.equal(res.data.files.find((f) => f.path === 'big.bin').size, 2_000_000);
    assert.deepEqual(readFileSync(h.at('chart.png')), png, 'a picture is never changed');
  } finally { await h.stop(); }
});

test('a picture is served only when the folder lists it as one; the response is an image with nosniff', async () => {
  const h = await setup();
  try {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
    writeFileSync(h.at('chart.png'), png);
    writeFileSync(h.at('data.zip'), Buffer.from([0, 1]));
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    const get = (rel) => fetch(`${h.base}/api/folder/${projectId}/picture?path=${encodeURIComponent(rel)}`, { headers: { authorization: `Bearer ${h.token}` } });
    const ok = await get('chart.png');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'image/png');
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await ok.arrayBuffer()), png);
    assert.equal((await get('data.zip')).status, 404, 'other files never leave the server');
    assert.equal((await get('../chart.png')).status, 404, 'no path outside the list');
    assert.equal((await get('missing.png')).status, 404);
    assert.equal((await fetch(`${h.base}/api/folder/${projectId}/picture?path=chart.png`)).status, 401, 'needs the session');
  } finally { await h.stop(); }
});

test('a picture made by another program appears in the list, and goes when it is deleted', async () => {
  const h = await setup();
  try {
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    const listed = async (name) => (await h.api('GET', `/api/folder/${projectId}`, undefined, h.token)).data.files.some((f) => f.path === name);
    writeFileSync(h.at('plot.png'), Buffer.from([0x89, 0x50, 0, 0]));
    await until(() => listed('plot.png'));
    assert.deepEqual([...(await docFiles(h, projectId)).keys()], [], 'never in the text document');
    rmSync(h.at('plot.png'));
    await until(async () => !(await listed('plot.png')));
  } finally { await h.stop(); }
});

test('readDisk: a picture is never read as text, even when its bytes are text', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('note.png'), 'hello!');
    const d = await readDisk(h.dir, 'note.png');
    assert.equal(d.other, 'picture');
    assert.equal(d.size, 6);
    assert.equal(d.text, undefined);
  } finally { await h.stop(); }
});

