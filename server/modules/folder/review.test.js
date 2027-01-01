import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot, makeUser } from '../../test/helpers.js';

const until = async (fn, ms = 5000) => {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 25));
  }
};

// Temp folders are left in the system temp folder (this machine does not allow deleting them from tests).
async function setup() {
  const h = await boot({ folderLocal: true });
  const { user, token } = makeUser(h.ctx.db);
  const dir = mkdtempSync(join(tmpdir(), 'kiln-review-'));
  const at = (rel) => join(dir, rel);
  const files = (projectId) => h.ctx.services.sync.getProjectFiles(projectId);
  const review = (projectId) => h.api('GET', `/api/folder/${projectId}/review`, undefined, token).then((r) => r.data);
  const file = (projectId, path) => h.api('GET', `/api/folder/${projectId}/review/file?path=${encodeURIComponent(path)}`, undefined, token).then((r) => r.data);
  const post = (projectId, what, body) => h.api('POST', `/api/folder/${projectId}/review/${what}`, body, token);
  return { ...h, user, token, dir, at, files, review, file, post };
}
// Another program (Claude Code in a terminal) writes a file: temp file and rename, as editors do.
const writeOutside = (h, rel, text) => { writeFileSync(h.at(rel) + '.new', text); renameSync(h.at(rel) + '.new', h.at(rel)); };
const gitIn = (dir, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: dir, encoding: 'utf8' });

test('a change made by another program is listed with the text from before; Accept takes it in', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('a.py'), 'print(1)\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    assert.deepEqual((await h.review(projectId)).files, []);
    writeOutside(h, 'a.py', 'print(2)\n');
    await until(async () => (await h.files(projectId)).get('a.py') === 'print(2)\n');
    assert.deepEqual((await h.review(projectId)).files, [{ path: 'a.py', status: 'changed' }]);
    assert.deepEqual(await h.file(projectId, 'a.py'), { path: 'a.py', base: 'print(1)\n', current: 'print(2)\n' });
    // A second outside change keeps the first "before": the review shows everything since the person last looked.
    writeOutside(h, 'a.py', 'print(3)\n');
    await until(async () => (await h.files(projectId)).get('a.py') === 'print(3)\n');
    assert.equal((await h.file(projectId, 'a.py')).base, 'print(1)\n');
    assert.equal((await h.post(projectId, 'accept', { path: 'a.py', base: 'print(3)\n' })).status, 200);
    assert.deepEqual((await h.review(projectId)).files, []);
  } finally { await h.close(); }
});

test('new and deleted files are listed; what Kiln’s own user types is not', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('keep.txt'), 'one\n');
    writeFileSync(h.at('gone.txt'), 'bye\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    await h.ctx.services.sync.writeFile(projectId, 'keep.txt', 'one\ntwo\n'); // typed in Kiln
    await until(() => readFileSync(h.at('keep.txt'), 'utf8') === 'one\ntwo\n');
    writeFileSync(h.at('new.txt'), 'hello\n');
    renameSync(h.at('gone.txt'), join(h.dir, '..', `gone-${Date.now()}.txt`)); // moved out of the folder: gone for Kiln
    await until(async () => { const f = await h.files(projectId); return f.has('new.txt') && !f.has('gone.txt'); });
    assert.deepEqual((await h.review(projectId)).files, [{ path: 'gone.txt', status: 'deleted' }, { path: 'new.txt', status: 'added' }]);
    assert.deepEqual(await h.file(projectId, 'new.txt'), { path: 'new.txt', base: null, current: 'hello\n' });
    assert.deepEqual(await h.file(projectId, 'gone.txt'), { path: 'gone.txt', base: 'bye\n', current: null });
    // Reject is an edit in the document: putting the old file back clears it from the review.
    await h.ctx.services.sync.writeFile(projectId, 'gone.txt', 'bye\n');
    await h.ctx.services.sync.deleteFile(projectId, 'new.txt');
    await until(async () => (await h.review(projectId)).files.length === 0);
    await until(() => { try { return readFileSync(h.at('gone.txt'), 'utf8') === 'bye\n'; } catch { return false; } });
  } finally { await h.close(); }
});

test('a checkpoint outside Git keeps a copy; every change from then on is listed, Kiln’s own too', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('m.js'), 'let a = 1\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    const r = (await h.post(projectId, 'mode', { mode: 'checkpoint' })).data;
    assert.equal(r.mode, 'checkpoint');
    assert.equal(r.git, false);
    await h.ctx.services.sync.writeFile(projectId, 'm.js', 'let a = 2\n');
    await h.ctx.services.sync.writeFile(projectId, 'n.js', 'x\n');
    assert.deepEqual((await h.review(projectId)).files, [{ path: 'm.js', status: 'changed' }, { path: 'n.js', status: 'added' }]);
    assert.equal((await h.file(projectId, 'm.js')).base, 'let a = 1\n');
    assert.equal((await h.post(projectId, 'mode', { mode: 'outside' })).data.files.length, 0);
    assert.equal((await h.post(projectId, 'mode', { mode: 'nope' })).status, 400);
  } finally { await h.close(); }
});

test('in a Git repo: compare with the last commit, and a checkpoint that leaves the repo as it was', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('t.py'), 'a = 1\n');
    gitIn(h.dir, 'init', '-q');
    gitIn(h.dir, 'add', 't.py');
    gitIn(h.dir, 'commit', '-q', '-m', 'one');
    writeFileSync(h.at('t.py'), 'a = 2\n'); // changed and not committed
    writeFileSync(h.at('loose.txt'), 'not tracked\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    const head = (await h.post(projectId, 'mode', { mode: 'head' })).data;
    assert.equal(head.git, true);
    assert.deepEqual(head.files, [{ path: 'loose.txt', status: 'added' }, { path: 't.py', status: 'changed' }]);
    assert.equal((await h.file(projectId, 't.py')).base, 'a = 1\n');

    const statusBefore = gitIn(h.dir, 'status', '--porcelain');
    const cp = (await h.post(projectId, 'mode', { mode: 'checkpoint' })).data;
    assert.deepEqual(cp.files, []);
    assert.equal(gitIn(h.dir, 'status', '--porcelain'), statusBefore, 'the checkpoint changed nothing in the repo');
    assert.equal(gitIn(h.dir, 'stash', 'list'), '', 'no stash entry was made');
    writeOutside(h, 't.py', 'a = 3\n');
    writeOutside(h, 'loose.txt', 'changed\n');
    await until(async () => (await h.files(projectId)).get('loose.txt') === 'changed\n');
    await until(async () => (await h.files(projectId)).get('t.py') === 'a = 3\n');
    assert.deepEqual((await h.review(projectId)).files, [{ path: 'loose.txt', status: 'changed' }, { path: 't.py', status: 'changed' }]);
    assert.equal((await h.file(projectId, 't.py')).base, 'a = 2\n');
    assert.equal((await h.file(projectId, 'loose.txt')).base, 'not tracked\n');
    // Accept one block: the page sends "before" with that block taken in.
    await h.post(projectId, 'accept', { path: 't.py', base: 'a = 3\n' });
    assert.deepEqual((await h.review(projectId)).files, [{ path: 'loose.txt', status: 'changed' }]);
  } finally { await h.close(); }
});

test('the terminal’s checkpoint command starts a review and tells the page', async () => {
  const h = await setup();
  try {
    writeFileSync(h.at('a.txt'), 'x\n');
    const { projectId } = await h.ctx.services.folder.open(h.user, h.dir);
    const pushed = [];
    const off = h.ctx.hub.publish;
    h.ctx.hub.publish = (topic, msg) => { pushed.push(msg); return off.call(h.ctx.hub, topic, msg); };
    assert.equal((await h.ctx.services.folder.checkpoint(projectId)).mode, 'checkpoint');
    assert.ok(pushed.some((m) => m.t === 'folder.review' && m.mode === 'checkpoint'));
    assert.equal(await h.ctx.services.folder.checkpoint('p_none'), null);
  } finally { await h.close(); }
});

test('watchTree keeps reporting a file that another program replaces by a rename, and sees new folders', async () => {
  const { watchTree } = await import('./files.js');
  const { mkdirSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'kiln-watch-'));
  writeFileSync(join(dir, 'a.txt'), '0');
  const seen = [];
  const w = watchTree(dir, (rel) => seen.push(rel), (e) => seen.push('error ' + e.message), true);
  try {
    await new Promise((r) => setTimeout(r, 100));
    for (let i = 1; i <= 3; i++) {
      const before = seen.length;
      writeFileSync(join(dir, 'a.txt.new'), String(i));
      renameSync(join(dir, 'a.txt.new'), join(dir, 'a.txt'));
      await until(() => seen.slice(before).includes('a.txt'), 2000);
    }
    mkdirSync(join(dir, 'sub'));
    await until(() => seen.includes('sub'), 2000);
    await new Promise((r) => setTimeout(r, 100)); // the new folder's own watcher starts
    writeFileSync(join(dir, 'sub', 'b.txt'), 'x');
    await until(() => seen.includes('sub/b.txt'), 2000);
    assert.ok(!seen.some((s) => String(s).startsWith('error')));
  } finally { w.close(); }
});
