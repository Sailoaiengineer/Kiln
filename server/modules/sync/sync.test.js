import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';
import { connectY } from '../../test/yclient.js';

const until = async (fn, ms = 3000) => {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
};
const closeCode = (ws) => new Promise((r) => ws.once('close', (code) => r(code)));
const files = (c) => c.doc.getMap('files');
const text = (c, path) => files(c).get(path)?.toString();

function setupProject(ctx) {
  const owner = makeUser(ctx.db, 'Owner');
  const pid = makeProject(ctx.db, owner.user.id);
  const editor = makeUser(ctx.db, 'Editor');
  addMember(ctx.db, pid, editor.user.id, 'Editor');
  const viewer = makeUser(ctx.db, 'Viewer');
  addMember(ctx.db, pid, viewer.user.id, 'Viewer');
  return { pid, owner, editor, viewer, name: `project:${pid}` };
}

test('two editors converge on concurrent edits to the same Y.Text', async () => {
  const t = await boot();
  try {
    const { pid, owner, editor, name } = setupProject(t.ctx);
    const a = connectY(t.port, owner.token, name);
    const b = connectY(t.port, editor.token, name);
    await Promise.all([a.synced, b.synced]);
    a.doc.transact(() => files(a).set('main.py', new Y.Text('middle')));
    await until(() => text(b, 'main.py') === 'middle');

    // Both edits are made before either side sees the other's change.
    files(a).get('main.py').insert(0, 'A-');
    files(b).get('main.py').insert(files(b).get('main.py').length, '-B');
    await until(() => text(a, 'main.py') === 'A-middle-B' && text(b, 'main.py') === 'A-middle-B');
    await until(async () => (await t.ctx.services.sync.getProjectFiles(pid)).get('main.py') === 'A-middle-B');
    a.close(); b.close();
  } finally { await t.close(); }
});

test('a late joiner receives the full document state', async () => {
  const t = await boot();
  try {
    const { pid, owner, editor, name } = setupProject(t.ctx);
    const a = connectY(t.port, owner.token, name);
    await a.synced;
    a.doc.transact(() => { files(a).set('x.txt', new Y.Text('hello')); files(a).set('y.txt', new Y.Text('world')); });
    await until(async () => (await t.ctx.services.sync.getProjectFiles(pid)).size === 2);
    a.close();
    const late = connectY(t.port, editor.token, name);
    await late.synced;
    assert.equal(text(late, 'x.txt'), 'hello');
    assert.equal(text(late, 'y.txt'), 'world');
    late.close();
  } finally { await t.close(); }
});

test('document state survives a full app restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kiln-yjs-'));
  const dbPath = join(dir, 'kiln.db');
  let t = await boot({ dbPath });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    c.doc.transact(() => files(c).set('keep.txt', new Y.Text('debounced body')));
    // The debounced save lands while the client is still connected (1 s after the last update).
    await until(() => t.ctx.db.prepare('SELECT 1 FROM yjs_docs WHERE name = ?').get(name));
    c.doc.transact(() => files(c).set('late.txt', new Y.Text('saved on close')));
    await until(async () => (await t.ctx.services.sync.getProjectFiles(pid)).has('late.txt'));
    c.close();
    await t.close();

    t = await boot({ dbPath });
    const r = connectY(t.port, owner.token, name);
    await r.synced;
    assert.equal(text(r, 'keep.txt'), 'debounced body');
    assert.equal(text(r, 'late.txt'), 'saved on close');
    r.close();
  } finally { await t.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('viewer edits are dropped and never persisted, while viewer still receives updates and awareness', async () => {
  const t = await boot();
  try {
    const { pid, owner, viewer, name } = setupProject(t.ctx);
    const o = connectY(t.port, owner.token, name);
    const v = connectY(t.port, viewer.token, name);
    await Promise.all([o.synced, v.synced]);

    o.doc.transact(() => files(o).set('a.txt', new Y.Text('owner text')));
    await until(() => text(v, 'a.txt') === 'owner text');

    v.doc.transact(() => files(v).set('evil.txt', new Y.Text('nope')));
    // Viewer's awareness travels after its dropped update on the same socket, so once the owner sees it the drop was processed.
    v.awareness.setLocalState({ user: { id: viewer.user.id, name: 'Viewer' } });
    await until(() => [...o.awareness.getStates().values()].some((s) => s.user?.id === viewer.user.id));
    assert.equal(files(o).has('evil.txt'), false);

    o.doc.transact(() => files(o).set('b.txt', new Y.Text('second')));
    await until(() => text(v, 'b.txt') === 'second');
    assert.equal(files(o).has('evil.txt'), false);
    assert.equal((await t.ctx.services.sync.getProjectFiles(pid)).has('evil.txt'), false);

    await until(() => t.ctx.db.prepare('SELECT 1 FROM yjs_docs WHERE name = ?').get(name));
    const row = t.ctx.db.prepare('SELECT state FROM yjs_docs WHERE name = ?').get(name);
    const stored = new Y.Doc();
    Y.applyUpdate(stored, row.state);
    assert.equal(stored.getMap('files').has('evil.txt'), false);
    assert.equal(stored.getMap('files').get('b.txt').toString(), 'second');

    o.awareness.setLocalState({ user: { id: owner.user.id, name: 'Owner' } });
    await until(() => [...v.awareness.getStates().values()].some((s) => s.user?.id === owner.user.id));
    o.close(); v.close();
  } finally { await t.close(); }
});

test('non-members and malformed document names are rejected before syncing', async () => {
  const t = await boot();
  try {
    const { pid, owner } = setupProject(t.ctx);
    const outsider = makeUser(t.ctx.db, 'Outsider');
    const out = connectY(t.port, outsider.token, `project:${pid}`);
    assert.equal(await closeCode(out.ws), 4403);

    for (const bad of ['project:', `project:${'a'.repeat(65)}`, 'project:a b', `files:${pid}`, `project:${pid}/../x`, 'scene:', 'project:x.y']) {
      const c = connectY(t.port, owner.token, bad);
      assert.equal(await closeCode(c.ws), 4400, bad);
    }
  } finally { await t.close(); }
});

test('awareness is relayed to peers, given to late joiners, and removed when a connection closes', async () => {
  const t = await boot();
  try {
    const { owner, editor, name } = setupProject(t.ctx);
    const o = connectY(t.port, owner.token, name);
    const e = connectY(t.port, editor.token, name);
    await Promise.all([o.synced, e.synced]);
    e.awareness.setLocalState({ user: { id: editor.user.id, name: 'Editor' } });
    const seen = (c) => [...c.awareness.getStates().values()].some((s) => s.user?.id === editor.user.id);
    await until(() => seen(o));

    const late = connectY(t.port, owner.token, name);
    await late.synced;
    await until(() => seen(late));

    const eid = e.doc.clientID;
    e.close();
    await until(() => !o.awareness.getStates().has(eid));
    await until(() => !late.awareness.getStates().has(eid));
    o.close(); late.close();
  } finally { await t.close(); }
});

test('services write, replace and delete files, and writes reach connected clients live', async () => {
  const t = await boot();
  try {
    const { pid, editor, name } = setupProject(t.ctx);
    const s = t.ctx.services.sync;
    const e = connectY(t.port, editor.token, name);
    await e.synced;

    await s.writeFile(pid, 'src/main.py', 'print(1)');
    await until(() => text(e, 'src/main.py') === 'print(1)');
    await s.writeFile(pid, 'src/main.py', 'print(2)');
    await until(() => text(e, 'src/main.py') === 'print(2)');
    assert.deepEqual([...(await s.getProjectFiles(pid))], [['src/main.py', 'print(2)']]);

    await s.deleteFile(pid, 'src/main.py');
    await until(() => !files(e).has('src/main.py'));
    assert.equal((await s.getProjectFiles(pid)).size, 0);

    for (const bad of ['/etc/passwd', '../x', 'a/../../b', '', 'a//b', 'x'.repeat(257)]) {
      await assert.rejects(s.writeFile(pid, bad, 'x'), { status: 400 }, bad);
    }
    e.close();
  } finally { await t.close(); }
});

test('disconnectUser closes that user connections to the project docs only', async () => {
  const t = await boot();
  try {
    const { pid, owner, editor } = setupProject(t.ctx);
    const p = connectY(t.port, editor.token, `project:${pid}`);
    const sc = connectY(t.port, editor.token, `scene:${pid}`);
    const o = connectY(t.port, owner.token, `project:${pid}`);
    await Promise.all([p.synced, sc.synced, o.synced]);
    const codes = [closeCode(p.ws), closeCode(sc.ws)];
    t.ctx.services.sync.disconnectUser(pid, editor.user.id);
    assert.deepEqual(await Promise.all(codes), [4403, 4403]);
    assert.equal(o.ws.readyState, 1);
    o.close();
  } finally { await t.close(); }
});

test('messages over 2 MB close the connection with 1009', async () => {
  const t = await boot();
  try {
    const { owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    const code = closeCode(c.ws);
    c.ws.send(new Uint8Array(2 * 1024 * 1024 + 1));
    assert.equal(await code, 1009);
  } finally { await t.close(); }
});
