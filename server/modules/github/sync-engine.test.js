import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../../lib/db.js';
import { coreMigrations } from '../../lib/core-schema.js';
import { migrations } from './schema.js';
import { createEngine } from './sync-engine.js';
import { createFakeGitHub } from './fake-client.js';
import { gitBlobSha } from './client.js';

const P = 'p1';
const U = 'u_owner';
const V = 'u_viewer';
const TARGET = { owner: 'acme', repo: 'app', branch: 'main' };
const LONG = 'x'.repeat(1024 * 1024 + 1);

// One project, a Map standing in for ctx.services.sync, and a fake GitHub. box.client is what clientFor returns.
function harness(remote = {}) {
  const db = openDb(':memory:');
  migrate(db, [...coreMigrations, ...migrations]);
  const now = Date.now();
  for (const [id, email] of [[U, 'owner@test.dev'], [V, 'viewer@test.dev']]) {
    db.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?,?,?,?)').run(id, email, id, now);
  }
  db.prepare('INSERT INTO projects (id, name, owner_id, created_at) VALUES (?,?,?,?)').run(P, 'demo', U, now);
  db.prepare('INSERT INTO members (project_id, user_id, role, added_at) VALUES (?,?,?,?)').run(P, U, 'Owner', now);
  db.prepare('INSERT INTO members (project_id, user_id, role, added_at) VALUES (?,?,?,?)').run(P, V, 'Viewer', now);

  const store = new Map();
  const sync = {
    async getProjectFiles() { return new Map(store); },
    async writeFile(_pid, path, content) { store.set(path, content); },
    async deleteFile(_pid, path) { store.delete(path); },
  };
  const gh = createFakeGitHub({ files: remote });
  const box = { client: gh };
  const engine = createEngine({ db, sync, clientFor: () => box.client });
  return { db, store, gh, box, engine };
}

async function linked(remote, local = {}) {
  const h = harness(remote);
  for (const [p, t] of Object.entries(local)) h.store.set(p, t);
  await h.engine.importRepo(P, TARGET, U);
  return h;
}

const baseOf = (h) => h.db.prepare('SELECT base_sha FROM github_links WHERE project_id = ?').get(P).base_sha;

test('import keeps text files and skips binary, non-UTF-8, oversized and .git files', async () => {
  const h = harness({
    'README.md': 'hello\n',
    'src/app.js': 'console.log(1)\n',
    'bom.txt': '\uFEFFhello\n',
    'image.bin': Buffer.from([0x89, 0x50, 0x00, 0x47]),
    'latin1.txt': Buffer.from([0x63, 0x61, 0x66, 0xe9]),
    'big.txt': LONG,
    '.git/config': '[core]\n',
  });
  const r = await h.engine.importRepo(P, TARGET, U);
  assert.equal(r.imported, 3);
  assert.deepEqual(r.skipped, [
    { path: '.git/config', reason: '.git directory' },
    { path: 'big.txt', reason: 'Larger than 1 MB' },
    { path: 'image.bin', reason: 'Binary file' },
    { path: 'latin1.txt', reason: 'Not UTF-8 text' },
  ]);
  assert.deepEqual([...h.store.keys()].sort(), ['README.md', 'bom.txt', 'src/app.js']);
  assert.equal(h.store.get('bom.txt'), '\uFEFFhello\n');
  const s = await h.engine.status(P);
  assert.deepEqual(s.changes, []); // the BOM file hashes to its remote sha
  assert.deepEqual(s.link, { owner: 'acme', repo: 'app', branch: 'main', baseSha: h.gh.head() });
});

test('import is refused with a clear error when the text would pass the project size limit, and nothing is imported', async () => {
  const remote = {};
  for (let i = 0; i < 41; i++) remote[`data/part${i}.txt`] = 'x'.repeat(1024 * 1024); // 41 MiB of text
  const h = harness(remote);
  await assert.rejects(h.engine.importRepo(P, TARGET, U), (e) => e.status === 413 && /40 MB/.test(e.message));
  assert.equal(h.store.size, 0);
  assert.equal(h.db.prepare('SELECT 1 FROM github_links WHERE project_id = ?').get(P), undefined);
});

test('binary files do not use up the 2000-file limit, so text files after them are imported', async () => {
  const remote = {};
  for (let i = 0; i < 1500; i++) remote[`assets/img${String(i).padStart(4, '0')}.bin`] = Buffer.from([0x89, 0x00, 0x47]);
  for (let i = 0; i < 1000; i++) remote[`docs/n${String(i).padStart(4, '0')}.md`] = `# note ${i}\n`;
  const h = harness(remote);
  const r = await h.engine.importRepo(P, TARGET, U);
  assert.equal(r.imported, 1000);
  assert.equal(r.skipped.filter((s) => s.reason === 'Binary file').length, 1500);
  assert.equal(r.skipped.filter((s) => s.reason === 'Over the 2000-file limit').length, 0);
});

test('import overwrites same-path project files and keeps the others', async () => {
  const h = await linked({ 'README.md': 'from repo\n' }, { 'README.md': 'local draft\n', 'notes.txt': 'mine\n' });
  assert.equal(h.store.get('README.md'), 'from repo\n');
  assert.deepEqual((await h.engine.status(P)).changes, [{ path: 'notes.txt', status: 'added' }]);
});

test('import reads at most 2000 files and reports the rest', async () => {
  const remote = {};
  for (let i = 0; i <= 2000; i++) remote[`f${String(i).padStart(4, '0')}.txt`] = `${i}\n`;
  const h = harness(remote);
  const r = await h.engine.importRepo(P, TARGET, U);
  assert.equal(r.imported, 2000);
  assert.deepEqual(r.skipped, [{ path: 'f2000.txt', reason: 'Over the 2000-file limit' }]);
  assert.equal(h.store.size, 2000);
});

test('status reports added, modified and deleted files after edits', async () => {
  const h = await linked({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
  h.store.set('a.txt', 'ONE\n');
  h.store.delete('b.txt');
  h.store.set('c.txt', 'three\n');
  const s = await h.engine.status(P);
  assert.deepEqual(s.changes, [
    { path: 'a.txt', status: 'modified' },
    { path: 'b.txt', status: 'deleted' },
    { path: 'c.txt', status: 'added' },
  ]);
  assert.equal(s.link.baseSha, h.gh.head());
});

test('commit pushes modified, deleted and added files in one commit on top of the base', async () => {
  const h = await linked({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
  const before = h.gh.head();
  h.store.set('a.txt', 'ONE\n');
  h.store.delete('b.txt');
  h.store.set('dir/c.txt', 'three\n');
  const r = await h.engine.commit(P, { message: 'Edit a, drop b, add c' }, U);
  assert.deepEqual(r.committed, ['a.txt', 'b.txt', 'dir/c.txt']);
  assert.equal(r.sha, h.gh.head());
  assert.deepEqual(Object.fromEntries(h.gh.remoteFiles()), { 'a.txt': 'ONE\n', 'dir/c.txt': 'three\n' });
  assert.deepEqual((await h.gh.getCommit('acme', 'app', r.sha)).parents, [before]);
  assert.deepEqual(await h.engine.status(P), { link: { owner: 'acme', repo: 'app', branch: 'main', baseSha: r.sha }, changes: [] });
});

test('an unnamed tab is not a change and is not committed, even by a commit of everything', async () => {
  const h = await linked({ 'a.txt': 'one\n' });
  h.store.set('a.txt', 'ONE\n');
  h.store.set('Untitled-1', 'print("draft")\n');
  h.store.set('src/Untitled-2', 'x\n');
  assert.deepEqual((await h.engine.status(P)).changes, [{ path: 'a.txt', status: 'modified' }]);
  const r = await h.engine.commit(P, { message: 'all' }, U);
  assert.deepEqual(r.committed, ['a.txt']);
  assert.equal(h.gh.remoteFiles().has('Untitled-1'), false);
  assert.equal(h.gh.remoteFiles().has('src/Untitled-2'), false);
});

test('commit with paths commits only those files and leaves the rest as changes', async () => {
  const h = await linked({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
  h.store.set('a.txt', 'ONE\n');
  h.store.delete('b.txt');
  h.store.set('c.txt', 'three\n');
  const r = await h.engine.commit(P, { message: 'only a', paths: ['a.txt'] }, U);
  assert.deepEqual(r.committed, ['a.txt']);
  assert.deepEqual(Object.fromEntries(h.gh.remoteFiles()), { 'a.txt': 'ONE\n', 'b.txt': 'two\n' });
  assert.deepEqual((await h.engine.status(P)).changes, [
    { path: 'b.txt', status: 'deleted' },
    { path: 'c.txt', status: 'added' },
  ]);
  const r2 = await h.engine.commit(P, { message: 'the rest' }, U);
  assert.deepEqual(r2.committed, ['b.txt', 'c.txt']);
  assert.deepEqual(Object.fromEntries(h.gh.remoteFiles()), { 'a.txt': 'ONE\n', 'c.txt': 'three\n' });
  assert.deepEqual((await h.engine.status(P)).changes, []);
});

test('commit refuses a file over 1 MB, names it, and commits nothing', async () => {
  const h = await linked({ 'a.txt': 'one\n' });
  const before = h.gh.head();
  h.store.set('a.txt', 'two\n');
  h.store.set('big.txt', LONG);
  await assert.rejects(h.engine.commit(P, { message: 'big' }, U), (e) => e.status === 413 && /^big\.txt is larger than 1 MB/.test(e.message));
  assert.equal(h.gh.head(), before);
  const r = await h.engine.commit(P, { message: 'small only', paths: ['a.txt'] }, U);
  assert.deepEqual(r.committed, ['a.txt']);
});

test('commit refuses an empty change set and a bad message or paths', async () => {
  const h = await linked({ 'a.txt': 'one\n' });
  const before = h.gh.head();
  await assert.rejects(h.engine.commit(P, { message: 'nothing' }, U), { status: 400, message: 'Nothing to commit' });
  h.store.set('a.txt', 'two\n');
  await assert.rejects(h.engine.commit(P, { message: '' }, U), { status: 400 });
  await assert.rejects(h.engine.commit(P, { message: 'x'.repeat(2001) }, U), { status: 400 });
  await assert.rejects(h.engine.commit(P, { message: 'ok', paths: 'a.txt' }, U), { status: 400 });
  await assert.rejects(h.engine.commit(P, { message: 'ok', paths: ['nope.txt'] }, U), { status: 400, message: 'Nothing to commit' });
  assert.equal(h.gh.head(), before);
  assert.equal(baseOf(h), before);
});

test('commit is refused with 409 when the branch moved on GitHub, and the base stays put', async () => {
  const h = await linked({ 'a.txt': 'one\n' });
  const base = h.gh.head();
  h.gh.pushRemote({ 'a.txt': 'theirs\n' }, 'teammate');
  h.store.set('a.txt', 'mine\n');
  await assert.rejects(h.engine.commit(P, { message: 'mine' }, U), {
    status: 409,
    message: 'GitHub has new commits on this branch. Pull first.',
  });
  assert.equal(baseOf(h), base);
  assert.deepEqual((await h.engine.status(P)).changes, [{ path: 'a.txt', status: 'modified' }]);
});

test('commit does not overwrite a remote file that Kiln does not track', async () => {
  const h = await linked({ 'pic.png': Buffer.from([0, 1]), 'a.txt': 'one\n' });
  const base = h.gh.head();
  h.store.set('pic.png', 'my text\n');
  await assert.rejects(h.engine.commit(P, { message: 'm' }, U), {
    status: 409,
    message: 'pic.png already exists on GitHub and is not tracked here, so it was not overwritten',
  });
  assert.equal(h.gh.head(), base);
  assert.deepEqual((await h.engine.status(P)).changes, [{ path: 'pic.png', status: 'added' }]);
});

test('a push that lands after the head check is still refused by the ref update', async () => {
  const h = await linked({ 'a.txt': 'one\n' });
  const base = baseOf(h);
  const gh = h.gh;
  h.box.client = {
    ...gh,
    async getBranchHead(...args) {
      const sha = await gh.getBranchHead(...args);
      gh.pushRemote({ 'z.txt': 'z\n' }, 'late push');
      return sha;
    },
  };
  h.store.set('a.txt', 'two\n');
  await assert.rejects(h.engine.commit(P, { message: 'm' }, U), { status: 409 });
  assert.equal(baseOf(h), base);
});

test('pull applies remote edits and additions to files without local edits', async () => {
  const h = await linked({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
  h.gh.pushRemote({ 'a.txt': 'ONE\n', 'd.txt': 'new\n' }, 'teammate');
  assert.deepEqual(await h.engine.pull(P, U), { updated: ['a.txt', 'd.txt'], deleted: [], conflicts: [] });
  assert.equal(h.store.get('a.txt'), 'ONE\n');
  assert.equal(h.store.get('d.txt'), 'new\n');
  const s = await h.engine.status(P);
  assert.deepEqual(s.changes, []);
  assert.equal(s.link.baseSha, h.gh.head());
  assert.deepEqual(await h.engine.pull(P, U), { updated: [], deleted: [], conflicts: [] });
});

test('pull merges non-overlapping edits and writes conflict markers for clashing ones', async () => {
  const h = await linked({ 'clean.txt': 'line1\nline2\nline3\n', 'clash.txt': 'a\n' });
  h.gh.pushRemote({ 'clean.txt': 'REMOTE1\nline2\nline3\n', 'clash.txt': 'theirs\n' }, 'teammate');
  h.store.set('clean.txt', 'line1\nline2\nLOCAL3\n');
  h.store.set('clash.txt', 'mine\n');
  assert.deepEqual(await h.engine.pull(P, U), { updated: ['clean.txt'], deleted: [], conflicts: ['clash.txt'] });
  assert.equal(h.store.get('clean.txt'), 'REMOTE1\nline2\nLOCAL3\n');
  assert.match(h.store.get('clash.txt'), /^<<<<<<< Kiln\n/m);
  assert.match(h.store.get('clash.txt'), /^>>>>>>> GitHub$/m);
  const s = await h.engine.status(P);
  assert.deepEqual(s.changes, [
    { path: 'clash.txt', status: 'modified' },
    { path: 'clean.txt', status: 'modified' },
  ]);
  assert.equal(s.link.baseSha, h.gh.head());
});

test('pull deletes a file the remote deleted when it was not edited locally', async () => {
  const h = await linked({ 'keep.txt': 'k\n', 'gone.txt': 'g\n' });
  h.gh.pushRemote({ 'gone.txt': null }, 'teammate removes');
  assert.deepEqual(await h.engine.pull(P, U), { updated: [], deleted: ['gone.txt'], conflicts: [] });
  assert.deepEqual([...h.store.keys()], ['keep.txt']);
  assert.deepEqual((await h.engine.status(P)).changes, []);
});

test('pull keeps a local edit to a file the remote deleted and lists it as a conflict', async () => {
  const h = await linked({ 'gone.txt': 'g\n' });
  h.gh.pushRemote({ 'gone.txt': null }, 'teammate removes');
  h.store.set('gone.txt', 'my edit\n');
  assert.deepEqual(await h.engine.pull(P, U), { updated: [], deleted: [], conflicts: ['gone.txt'] });
  assert.equal(h.store.get('gone.txt'), 'my edit\n');
  assert.deepEqual((await h.engine.status(P)).changes, [{ path: 'gone.txt', status: 'added' }]);
});

test('pull skips a file the remote added as binary', async () => {
  const h = await linked({ 'a.txt': 'one\n' });
  h.gh.pushRemote({ 'pic.png': Buffer.from([0, 1, 2]), 'a.txt': 'two\n' }, 'teammate');
  assert.deepEqual(await h.engine.pull(P, U), { updated: ['a.txt'], deleted: [], conflicts: [] });
  assert.equal(h.store.has('pic.png'), false);
  assert.deepEqual((await h.engine.status(P)).changes, []);
});

test('operations on one project run one at a time', async () => {
  const h = await linked({ 'a.txt': 'one\n' });
  h.store.set('a.txt', 'two\n');
  let release;
  const gate = new Promise((r) => { release = r; });
  let heads = 0;
  h.box.client = {
    ...h.gh,
    async getBranchHead(...args) {
      if (heads++ === 0) await gate; // holds the first commit inside its critical section
      return h.gh.getBranchHead(...args);
    },
  };
  const commit = h.engine.commit(P, { message: 'first' }, U);
  const status = h.engine.status(P);
  let statusDone = false;
  status.then(() => { statusDone = true; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(statusDone, false, 'status waits for the commit in progress');
  release();
  const [c, s] = await Promise.all([commit, status]);
  assert.equal(s.link.baseSha, c.sha);
  assert.deepEqual(s.changes, []);
  // a failed operation does not block the ones queued after it
  await assert.rejects(h.engine.commit(P, { message: 'nothing' }, U), { status: 400 });
  assert.deepEqual((await h.engine.status(P)).changes, []);
});

test('unlink forgets the link and its base and keeps the files', async () => {
  const h = await linked({ 'a.txt': 'one\n' });
  h.store.set('a.txt', 'changed');
  await h.engine.unlink(P);
  assert.deepEqual(await h.engine.status(P), { link: null, changes: [] });
  assert.equal(h.store.get('a.txt'), 'changed');
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM github_base').get().n, 0);
  await assert.rejects(h.engine.commit(P, { message: 'm' }, U), { status: 400, message: 'Project is not linked to GitHub' });
});

test('viewers cannot import, commit or pull, and non-members get 404', async () => {
  const h = harness({ 'a.txt': 'x\n' });
  await assert.rejects(h.engine.importRepo(P, TARGET, V), { status: 403 });
  await h.engine.importRepo(P, TARGET, U);
  h.store.set('a.txt', 'y\n');
  await assert.rejects(h.engine.commit(P, { message: 'm' }, V), { status: 403 });
  await assert.rejects(h.engine.pull(P, V), { status: 403 });
  await assert.rejects(h.engine.commit(P, { message: 'm' }, 'u_stranger'), { status: 404 });
});

test('fake GitHub hashes blobs like gitBlobSha and refuses non-fast-forward ref updates', async () => {
  const gh = createFakeGitHub({ files: { 'a.txt': 'one\n' } });
  const old = gh.head();
  const blob = await gh.createBlob('acme', 'app', 'h\u00e9llo\n');
  assert.equal(blob, gitBlobSha('h\u00e9llo\n'));
  gh.pushRemote({ 'a.txt': 'two\n' });
  await assert.rejects(gh.updateRef('acme', 'app', 'main', old), { status: 409 });
  const tree = (await gh.getCommit('acme', 'app', gh.head())).tree;
  const newTree = await gh.createTree('acme', 'app', tree, [{ path: 'b.txt', sha: blob }]);
  const c = await gh.createCommit('acme', 'app', { message: 'm', tree: newTree, parents: [gh.head()] });
  await gh.updateRef('acme', 'app', 'main', c);
  assert.equal(gh.head(), c);
  assert.deepEqual(Object.fromEntries(gh.remoteFiles()), { 'a.txt': 'two\n', 'b.txt': 'h\u00e9llo\n' });
});
