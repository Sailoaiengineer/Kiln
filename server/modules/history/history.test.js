import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';
import { connectY } from '../../test/yclient.js';

const until = async (fn, ms = 4000) => {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const files = (c) => c.doc.getMap('files');
const text = (c, path) => files(c).get(path)?.toString();
// Writes a whole file in one transaction, as the editor does on save.
function setText(c, path, value) {
  c.doc.transact(() => {
    const f = files(c);
    const t = f.get(path);
    if (!t) f.set(path, new Y.Text(value));
    else { t.delete(0, t.length); t.insert(0, value); }
  });
}
const HISTORY = { quietMs: 60, maxMs: 4000 };

function setupProject(ctx) {
  const owner = makeUser(ctx.db, 'Owner');
  const pid = makeProject(ctx.db, owner.user.id);
  const editor = makeUser(ctx.db, 'Editor');
  addMember(ctx.db, pid, editor.user.id, 'Editor');
  const viewer = makeUser(ctx.db, 'Viewer');
  addMember(ctx.db, pid, viewer.user.id, 'Viewer');
  const stranger = makeUser(ctx.db, 'Stranger');
  return { pid, owner, editor, viewer, stranger, name: `project:${pid}` };
}
const versionsOf = async (t, pid, token, path) => (await t.api('GET', `/api/projects/${pid}/history?path=${encodeURIComponent(path)}`, undefined, token)).data.versions;
const deletedOf = async (t, pid, token) => (await t.api('GET', `/api/projects/${pid}/history/deleted`, undefined, token)).data.files;
const countVersions = (t, pid) => t.ctx.db.prepare('SELECT COUNT(*) AS n FROM history_versions WHERE project_id = ?').get(pid).n;

test('an edit is recorded once the file has been quiet, with its author and size', async () => {
  const t = await boot({ history: HISTORY });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'main.py', 'print(1)');
    await until(async () => (await versionsOf(t, pid, owner.token, 'main.py')).length === 1);
    const [v] = await versionsOf(t, pid, owner.token, 'main.py');
    assert.equal(v.reason, 'edit');
    assert.equal(v.size, 'print(1)'.length);
    assert.deepEqual(v.authors, [{ id: owner.user.id, name: 'Owner' }]);
    const full = await t.api('GET', `/api/projects/${pid}/history/versions/${v.id}`, undefined, owner.token);
    assert.equal(full.status, 200);
    assert.equal(full.data.content, 'print(1)');
    assert.equal(full.data.path, 'main.py');
    c.close();
  } finally { await t.close(); }
});

test('typing is cut into versions at the max age, not at every keystroke', async () => {
  const t = await boot({ history: { quietMs: 150, maxMs: 400 } });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'big.txt', '');
    let text_ = '';
    for (let i = 0; i < 30; i++) { text_ += 'x'; setText(c, 'big.txt', text_); await sleep(25); }
    await until(async () => (await versionsOf(t, pid, owner.token, 'big.txt')).length >= 1);
    await sleep(200);
    const versions = await versionsOf(t, pid, owner.token, 'big.txt');
    assert.ok(versions.length >= 2, `expected a cut at the max age, got ${versions.length}`);
    assert.ok(versions.length <= 4, `expected few cuts while typing, got ${versions.length}`);
    c.close();
  } finally { await t.close(); }
});

test('unchanged content is not recorded twice', async () => {
  const t = await boot({ history: HISTORY });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'a.txt', 'A');
    await until(async () => (await versionsOf(t, pid, owner.token, 'a.txt')).length === 1);
    // Changed and changed back inside one quiet period: the window ends with the same content as the latest version.
    setText(c, 'a.txt', 'B');
    setText(c, 'a.txt', 'A');
    await sleep(250);
    assert.equal((await versionsOf(t, pid, owner.token, 'a.txt')).length, 1);
    // Writing the same content again is no change at all.
    await t.ctx.services.sync.writeFile(pid, 'a.txt', 'A');
    await sleep(250);
    assert.equal((await versionsOf(t, pid, owner.token, 'a.txt')).length, 1);
    c.close();
  } finally { await t.close(); }
});

test('authors lists every user who changed the file in the same window', async () => {
  const t = await boot({ history: { quietMs: 200, maxMs: 4000 } });
  try {
    const { pid, owner, editor, name } = setupProject(t.ctx);
    const a = connectY(t.port, owner.token, name);
    const b = connectY(t.port, editor.token, name);
    await Promise.all([a.synced, b.synced]);
    setText(a, 'shared.txt', 'one');
    await sleep(20);
    setText(b, 'shared.txt', 'one two');
    await until(async () => (await versionsOf(t, pid, owner.token, 'shared.txt')).length === 1);
    const [v] = await versionsOf(t, pid, owner.token, 'shared.txt');
    assert.deepEqual(v.authors.map((x) => x.id).sort(), [owner.user.id, editor.user.id].sort());
    a.close(); b.close();
  } finally { await t.close(); }
});

test('a deleted file keeps its last content, even when the delete came before the quiet period ended', async () => {
  const t = await boot({ history: { quietMs: 60_000, maxMs: 60_000 } });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'gone.txt', 'first');
    setText(c, 'gone.txt', 'last words');
    c.doc.transact(() => files(c).delete('gone.txt'));
    await until(async () => (await deletedOf(t, pid, owner.token)).length === 1);
    const [f] = await deletedOf(t, pid, owner.token);
    assert.equal(f.path, 'gone.txt');
    assert.equal(typeof f.deletedAt, 'number');
    const versions = await versionsOf(t, pid, owner.token, 'gone.txt');
    assert.equal(versions.length, 1);
    assert.equal(versions[0].reason, 'delete');
    assert.equal(versions[0].id, f.lastVersionId);
    assert.deepEqual(versions[0].authors, [{ id: owner.user.id, name: 'Owner' }]);
    const full = await t.api('GET', `/api/projects/${pid}/history/versions/${f.lastVersionId}`, undefined, owner.token);
    assert.equal(full.data.content, 'last words');
    c.close();
  } finally { await t.close(); }
});

test('deleting a recorded file keeps its content and lists it as deleted', async () => {
  const t = await boot({ history: HISTORY });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'old.txt', 'kept');
    await until(async () => (await versionsOf(t, pid, owner.token, 'old.txt')).length === 1);
    c.doc.transact(() => files(c).delete('old.txt'));
    await until(async () => (await deletedOf(t, pid, owner.token)).length === 1);
    const full = await t.api('GET', `/api/projects/${pid}/history/versions/${(await deletedOf(t, pid, owner.token))[0].lastVersionId}`, undefined, owner.token);
    assert.equal(full.data.reason, 'delete');
    assert.equal(full.data.content, 'kept');
    c.close();
  } finally { await t.close(); }
});

test('a rename records the old path as deleted and the new path after the quiet period', async () => {
  const t = await boot({ history: HISTORY });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'old.txt', 'body');
    await until(async () => (await versionsOf(t, pid, owner.token, 'old.txt')).length === 1);
    c.doc.transact(() => files(c).get('old.txt').setAttribute('kilnPath', 'new.txt'));
    await until(async () => (await versionsOf(t, pid, owner.token, 'new.txt')).length === 1);
    const old = await versionsOf(t, pid, owner.token, 'old.txt');
    assert.deepEqual(old.map((v) => v.reason), ['delete', 'edit']);
    const created = await versionsOf(t, pid, owner.token, 'new.txt');
    assert.equal(created[0].reason, 'edit');
    const full = await t.api('GET', `/api/projects/${pid}/history/versions/${created[0].id}`, undefined, owner.token);
    assert.equal(full.data.content, 'body');
    assert.deepEqual((await deletedOf(t, pid, owner.token)).map((f) => f.path), ['old.txt']);
    c.close();
  } finally { await t.close(); }
});

test('a file written by the server (import) is recorded with no author', async () => {
  const t = await boot({ history: HISTORY });
  try {
    const { pid, owner } = setupProject(t.ctx);
    await t.ctx.services.sync.writeFile(pid, 'imported.py', 'x = 1');
    await until(async () => (await versionsOf(t, pid, owner.token, 'imported.py')).length === 1);
    const [v] = await versionsOf(t, pid, owner.token, 'imported.py');
    assert.equal(v.reason, 'import');
    assert.deepEqual(v.authors, []);
  } finally { await t.close(); }
});

test('restore saves the live content first, writes the old content to every open editor, and records it', async () => {
  const t = await boot({ history: HISTORY });
  try {
    const { pid, owner, editor, name } = setupProject(t.ctx);
    const o = connectY(t.port, owner.token, name);
    const e = connectY(t.port, editor.token, name);
    await Promise.all([o.synced, e.synced]);
    setText(o, 'a.txt', 'v1');
    await until(async () => (await versionsOf(t, pid, owner.token, 'a.txt')).length === 1);
    const v1 = (await versionsOf(t, pid, owner.token, 'a.txt'))[0];
    await sleep(20);
    setText(o, 'a.txt', 'v2');
    await until(async () => (await versionsOf(t, pid, owner.token, 'a.txt')).length === 2);
    const v2 = (await versionsOf(t, pid, owner.token, 'a.txt'))[0];

    const res = await t.api('POST', `/api/projects/${pid}/history/versions/${v1.id}/restore`, {}, editor.token);
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.equal(res.data.path, 'a.txt');
    await until(() => text(e, 'a.txt') === 'v1');
    assert.equal(text(o, 'a.txt'), 'v1');

    // The live content (v2) was already recorded, so it is the undo point and no second copy is made.
    assert.equal(res.data.savedVersionId, v2.id);
    const versions = await versionsOf(t, pid, owner.token, 'a.txt');
    assert.equal(versions.length, 3);
    assert.equal(versions[0].reason, 'restore');
    assert.equal(versions[0].authors[0].id, editor.user.id);
    const restoredFull = await t.api('GET', `/api/projects/${pid}/history/versions/${versions[0].id}`, undefined, owner.token);
    assert.equal(restoredFull.data.content, 'v1');
    o.close(); e.close();
  } finally { await t.close(); }
});

test('live edits not yet recorded are saved as a restore version before the file is overwritten', async () => {
  const t = await boot({ history: { quietMs: 60_000, maxMs: 60_000 } });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    // A version to go back to, seeded directly; the live file is then typed into and stays unrecorded (quiet period is long).
    t.ctx.db.prepare('INSERT INTO history_versions (id, project_id, path, created_at, reason, size, content, authors) VALUES (?,?,?,?,?,?,?,?)')
      .run('v_seeded', pid, 'p.txt', Date.now(), 'edit', 3, 'old', '[]');
    setText(c, 'p.txt', 'typed, not yet quiet');
    const res = await t.api('POST', `/api/projects/${pid}/history/versions/v_seeded/restore`, {}, owner.token);
    assert.equal(res.status, 200);
    assert.ok(res.data.savedVersionId && res.data.savedVersionId !== 'v_seeded');
    assert.equal(text(c, 'p.txt'), 'old');
    const versions = await versionsOf(t, pid, owner.token, 'p.txt');
    const saved = versions.find((v) => v.id === res.data.savedVersionId);
    assert.equal(saved.reason, 'restore');
    assert.deepEqual(saved.authors, [{ id: owner.user.id, name: 'Owner' }]);
    const full = await t.api('GET', `/api/projects/${pid}/history/versions/${saved.id}`, undefined, owner.token);
    assert.equal(full.data.content, 'typed, not yet quiet');
    // The restored content itself is recorded too, as the newest version.
    assert.equal(versions[0].reason, 'restore');
    assert.equal((await t.api('GET', `/api/projects/${pid}/history/versions/${versions[0].id}`, undefined, owner.token)).data.content, 'old');
    c.close();
  } finally { await t.close(); }
});

test('restoring a deleted file recreates it at its path', async () => {
  const t = await boot({ history: HISTORY });
  try {
    const { pid, owner, editor, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'd.txt', 'keep me');
    await until(async () => (await versionsOf(t, pid, owner.token, 'd.txt')).length === 1);
    c.doc.transact(() => files(c).delete('d.txt'));
    await until(async () => (await deletedOf(t, pid, owner.token)).length === 1);
    const [f] = await deletedOf(t, pid, owner.token);
    const res = await t.api('POST', `/api/projects/${pid}/history/versions/${f.lastVersionId}/restore`, {}, editor.token);
    assert.equal(res.status, 200);
    assert.equal(res.data.savedVersionId, null, 'nothing live to save');
    assert.equal((await t.ctx.services.sync.getProjectFiles(pid)).get('d.txt'), 'keep me');
    assert.deepEqual(await deletedOf(t, pid, owner.token), []);
    c.close();
  } finally { await t.close(); }
});

test('restoring a deleted file is refused when the project is already at the file cap', { timeout: 30000 }, async () => {
  const t = await boot({ history: HISTORY });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'gone.txt', 'keep me');
    await until(async () => (await versionsOf(t, pid, owner.token, 'gone.txt')).length === 1);
    c.doc.transact(() => files(c).delete('gone.txt'));
    await until(async () => (await deletedOf(t, pid, owner.token)).length === 1);
    const [f] = await deletedOf(t, pid, owner.token);
    for (let i = 0; i < 2000; i++) await t.ctx.services.sync.writeFile(pid, `cap/f${i}.txt`, 'x');
    const res = await t.api('POST', `/api/projects/${pid}/history/versions/${f.lastVersionId}/restore`, {}, owner.token);
    assert.equal(res.status, 413);
    assert.equal((await t.ctx.services.sync.getProjectFiles(pid)).has('gone.txt'), false);
    assert.equal((await t.ctx.services.sync.getProjectFiles(pid)).size, 2000);
    c.close();
  } finally { await t.close(); }
});

test('a folder now at the path blocks restoring a deleted file (409)', async () => {
  const t = await boot({ history: HISTORY });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'f', 'file');
    await until(async () => (await versionsOf(t, pid, owner.token, 'f')).length === 1);
    c.doc.transact(() => files(c).delete('f'));
    await until(async () => (await deletedOf(t, pid, owner.token)).length === 1);
    const [f] = await deletedOf(t, pid, owner.token);
    setText(c, 'f/inner.txt', 'inside');
    const res = await t.api('POST', `/api/projects/${pid}/history/versions/${f.lastVersionId}/restore`, {}, owner.token);
    assert.equal(res.status, 409);
    assert.ok(res.data.error);
    assert.equal((await t.ctx.services.sync.getProjectFiles(pid)).has('f'), false);
    c.close();
  } finally { await t.close(); }
});

test('viewers can read history but cannot restore (403); non-members get 404 on every route', async () => {
  const t = await boot({ history: HISTORY });
  try {
    const { pid, owner, viewer, stranger, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'v.txt', 'seen');
    await until(async () => (await versionsOf(t, pid, owner.token, 'v.txt')).length === 1);
    const [v] = await versionsOf(t, pid, owner.token, 'v.txt');

    assert.equal((await t.api('GET', `/api/projects/${pid}/history?path=v.txt`, undefined, viewer.token)).status, 200);
    assert.equal((await t.api('GET', `/api/projects/${pid}/history/versions/${v.id}`, undefined, viewer.token)).status, 200);
    const denied = await t.api('POST', `/api/projects/${pid}/history/versions/${v.id}/restore`, {}, viewer.token);
    assert.equal(denied.status, 403);
    assert.equal((await t.ctx.services.sync.getProjectFiles(pid)).get('v.txt'), 'seen');

    const paths = [
      ['GET', `/api/projects/${pid}/history?path=v.txt`],
      ['GET', `/api/projects/${pid}/history/deleted`],
      ['GET', `/api/projects/${pid}/history/versions/${v.id}`],
      ['POST', `/api/projects/${pid}/history/versions/${v.id}/restore`],
    ];
    for (const [method, path] of paths) {
      assert.equal((await t.api(method, path, method === 'POST' ? {} : undefined, stranger.token)).status, 404, `${method} ${path}`);
    }
    c.close();
  } finally { await t.close(); }
});

test('bad input is rejected and foreign or unknown versions are 404', async () => {
  const t = await boot({ history: HISTORY });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const other = makeProject(t.ctx.db, owner.user.id, 'other');
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'w.txt', 'data');
    await until(async () => (await versionsOf(t, pid, owner.token, 'w.txt')).length === 1);
    const [v] = await versionsOf(t, pid, owner.token, 'w.txt');

    assert.equal((await t.api('GET', `/api/projects/${pid}/history`, undefined, owner.token)).status, 400);
    assert.equal((await t.api('GET', `/api/projects/${pid}/history?path=${encodeURIComponent('../etc/passwd')}`, undefined, owner.token)).status, 400);
    assert.equal((await t.api('GET', `/api/projects/${pid}/history?path=${encodeURIComponent('/abs.txt')}`, undefined, owner.token)).status, 400);
    assert.equal((await t.api('GET', `/api/projects/${pid}/history/versions/${encodeURIComponent('bad id!')}`, undefined, owner.token)).status, 400);
    assert.equal((await t.api('GET', `/api/projects/${pid}/history/versions/nope`, undefined, owner.token)).status, 404);
    assert.equal((await t.api('GET', `/api/projects/${other}/history/versions/${v.id}`, undefined, owner.token)).status, 404);
    assert.equal((await t.api('POST', `/api/projects/${other}/history/versions/${v.id}/restore`, {}, owner.token)).status, 404);
    assert.deepEqual(await versionsOf(t, pid, owner.token, 'never-existed.txt'), []);
    c.close();
  } finally { await t.close(); }
});

test('deleting a project deletes its history', async () => {
  const t = await boot({ history: HISTORY });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'p.txt', 'gone soon');
    await until(() => countVersions(t, pid) === 1);
    c.doc.transact(() => files(c).delete('p.txt'));
    await until(() => countVersions(t, pid) === 2);
    c.close();
    const res = await t.api('DELETE', `/api/projects/${pid}`, undefined, owner.token);
    assert.equal(res.status, 200);
    assert.equal(countVersions(t, pid), 0);
  } finally { await t.close(); }
});

test('at most perPath versions are kept for a path, the newest ones', async () => {
  const t = await boot({ history: { quietMs: 40, maxMs: 4000, perPath: 3 } });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    for (let i = 1; i <= 5; i++) {
      setText(c, 'r.txt', `rev ${i}`);
      await until(async () => (await versionsOf(t, pid, owner.token, 'r.txt')).length === Math.min(i, 3));
      await sleep(60);
    }
    const versions = await versionsOf(t, pid, owner.token, 'r.txt');
    assert.equal(versions.length, 3);
    const contents = [];
    for (const v of versions) contents.push((await t.api('GET', `/api/projects/${pid}/history/versions/${v.id}`, undefined, owner.token)).data.content);
    assert.deepEqual(contents, ['rev 5', 'rev 4', 'rev 3']);
    c.close();
  } finally { await t.close(); }
});

test('versions older than 30 days are dropped (except the newest of a live path), and the content budget drops the oldest first', async () => {
  const t = await boot({ history: { quietMs: 40, maxMs: 4000, budgetChars: 30 } });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    t.ctx.db.prepare('INSERT INTO history_versions (id, project_id, path, created_at, reason, size, content, authors) VALUES (?,?,?,?,?,?,?,?)')
      .run('v_ancient', pid, 'old.txt', Date.now() - 32 * 86_400_000, 'edit', 3, 'old', '[]');
    t.ctx.db.prepare('INSERT INTO history_versions (id, project_id, path, created_at, reason, size, content, authors) VALUES (?,?,?,?,?,?,?,?)')
      .run('v_ancient2', pid, 'old.txt', Date.now() - 31 * 86_400_000, 'edit', 3, 'olx', '[]');
    t.ctx.db.prepare('INSERT INTO history_versions (id, project_id, path, created_at, reason, size, content, authors) VALUES (?,?,?,?,?,?,?,?)')
      .run('v_gone', pid, 'gone.txt', Date.now() - 31 * 86_400_000, 'delete', 3, 'bye', '[]');
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'b.txt', 'x'.repeat(20));
    await until(async () => (await versionsOf(t, pid, owner.token, 'b.txt')).length === 1);
    await sleep(60);
    assert.deepEqual((await versionsOf(t, pid, owner.token, 'old.txt')).map((v) => v.id), ['v_ancient2'], 'the newest version of a path survives the age limit');
    assert.equal(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM history_versions WHERE path = ?').get('gone.txt').n, 0, 'a deleted file expires');
    setText(c, 'b.txt', 'y'.repeat(20));
    await sleep(60);
    await until(async () => {
      const v = await versionsOf(t, pid, owner.token, 'b.txt');
      return v.length === 1 && v[0].size === 20;
    });
    const [kept] = await versionsOf(t, pid, owner.token, 'b.txt');
    assert.equal((await t.api('GET', `/api/projects/${pid}/history/versions/${kept.id}`, undefined, owner.token)).data.content, 'y'.repeat(20));
    c.close();
  } finally { await t.close(); }
});

test('pending versions are recorded when the server shuts down', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kiln-history-'));
  const dbPath = join(dir, 'kiln.db');
  let t = await boot({ dbPath, history: { quietMs: 60_000, maxMs: 60_000 } });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'shutdown.txt', 'written just before stop');
    await until(() => t.ctx.db.prepare('SELECT 1 FROM yjs_docs WHERE name = ?').get(name));
    c.close();
    await sleep(20);
    await t.close();

    t = await boot({ dbPath, history: HISTORY });
    const row = t.ctx.db.prepare('SELECT content, reason FROM history_versions WHERE project_id = ? AND path = ?').get(pid, 'shutdown.txt');
    assert.deepEqual({ ...row }, { content: 'written just before stop', reason: 'edit' });
  } finally { await t.close(); rmSync(dir, { recursive: true, force: true }); }
});
test('deleting a project while a version is pending writes nothing for it, and the doc unload logs no error', async () => {
  const errors = [];
  const log = (level, ...args) => { if (level === 'error') errors.push(args); };
  const t = await boot({ log, history: { quietMs: 60_000, maxMs: 60_000 } });
  const { pid, owner, name } = setupProject(t.ctx);
  try {
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    setText(c, 'pending.txt', 'never saved');
    await until(() => t.ctx.db.prepare('SELECT 1 FROM yjs_docs WHERE name = ?').get(name));
    const res = await t.api('DELETE', `/api/projects/${pid}`, undefined, owner.token);
    assert.equal(res.status, 200);
    c.close();
    await sleep(20);
    assert.equal(countVersions(t, pid), 0);
  } finally { await t.close(); }
  // Closing unloads the doc: the dropped window must not be written (the project row is gone).
  assert.deepEqual(errors, []);
});
