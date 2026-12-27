import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot, makeUser, addMember } from '../../test/helpers.js';
import { copyNameFor, locate } from './files.js';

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
const saveNow = (h, projectId) => h.api('POST', `/api/folder/${projectId}/save`, {}, h.token);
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
    assert.equal((await saveNow(h, projectId)).data.ok, true);
    assert.equal(statSync(h.at('win.txt')).ino, ino, 'no rewrite when nothing changed');
    await h.ctx.services.sync.writeFile(projectId, 'win.txt', 'one\ntwo\nthree\n');
    const res = await saveNow(h, projectId);
    assert.equal(res.data.ok, true);
    assert.equal(read(h.at('win.txt')), 'one\r\ntwo\r\nthree\r\n');
    assert.equal(statSync(h.at('win.txt')).mode & 0o777, 0o640);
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
    const res = await saveNow(h, projectId);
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
    await saveNow(h, projectId);
    assert.deepEqual(readFileSync(h.at('data.bin')), bin);
    assert.equal(read(h.at('data (Kiln copy).bin')), 'text typed in Kiln\n');
  } finally { await h.stop(); }
});

test('deleting in Kiln deletes the real file only when it still matches what Kiln saw', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('gone.txt'), 'bye\n');
    writeFileSync(h.at('keep.txt'), 'kept\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    await h.ctx.services.sync.deleteFile(projectId, 'gone.txt');
    await h.ctx.services.sync.deleteFile(projectId, 'keep.txt');
    writeFileSync(h.at('keep.txt'), 'changed outside\n'); // disk moved on: Kiln must not delete it
    const res = await saveNow(h, projectId);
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
    assert.equal((await saveNow(h, projectId)).data.ok, true);
    assert.equal(existsSync(h.at('old.txt')), false);
    assert.equal(read(h.at('new.txt')), 'same text\n');
  } finally { await h.stop(); }
});

test('a symlink inside the folder is never followed, so nothing outside is written', async () => {
  const h = await setup();
  const outside = mkdtempSync(join(tmpdir(), 'kiln-outside-'));
  try {
    symlinkSync(outside, h.at('link'));
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    await h.ctx.services.sync.writeFile(projectId, 'link/evil.txt', 'escape\n');
    const res = await saveNow(h, projectId);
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
    const res = await saveNow(h, projectId);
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

test('locate refuses a path through a link', async () => {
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
