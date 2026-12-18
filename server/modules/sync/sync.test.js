import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import WebSocket from 'ws';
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const storedDoc = (db, name) => { const row = db.prepare('SELECT state FROM yjs_docs WHERE name = ?').get(name); if (!row) return null; const d = new Y.Doc(); Y.applyUpdate(d, row.state); return d; };
// Counts saves: every persist is one UPSERT into yjs_docs.
function countSaves(db) {
  const c = { n: 0 };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { if (sql.startsWith('INSERT INTO yjs_docs')) c.n++; return prepare(sql); };
  return c;
}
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

test('heartbeat: a /yjs socket that never answers a ping is terminated, a healthy one keeps syncing', async () => {
  const t = await boot({ realtime: { pingMs: 100 } });
  try {
    const { pid, owner, name } = setupProject(t.ctx);
    const dead = new WebSocket(`ws://127.0.0.1:${t.port}/yjs/${encodeURIComponent(name)}?token=${owner.token}`, { autoPong: false });
    const healthy = connectY(t.port, owner.token, name);
    await healthy.synced;
    assert.equal(await Promise.race([closeCode(dead), sleep(3000).then(() => 'still open')]), 1006);
    await t.ctx.services.sync.writeFile(pid, 'alive.txt', 'yes');
    await until(() => text(healthy, 'alive.txt') === 'yes');
    healthy.close();
  } finally { await t.close(); }
});

test('backpressure: a /yjs client that stops reading is terminated once its queue passes the limit; others keep syncing', async () => {
  const t = await boot({ realtime: { maxBuffered: 4 * 1024 * 1024 } });
  try {
    const { pid, owner, editor, name } = setupProject(t.ctx);
    const slow = connectY(t.port, editor.token, name);
    const fast = connectY(t.port, owner.token, name);
    await Promise.all([slow.synced, fast.synced]);
    slow.ws._socket.pause(); // the kernel buffers fill, then the server's queue for this socket grows past 4 MB
    // 100 MB in total is far more than kernel buffers can hold, so the stalled socket must be cut off.
    // Writes are paced so the healthy socket drains between them.
    const big = 'z'.repeat(1024 * 1024);
    for (let i = 0; i < 100; i++) { await t.ctx.services.sync.writeFile(pid, 'big.txt', `${i}${big}`); await sleep(20); }
    await until(() => text(fast, 'big.txt') === `99${big}`, 10_000);
    slow.ws._socket.resume(); // the terminated socket's close only shows once its pending reads are drained
    assert.equal(await Promise.race([closeCode(slow.ws), sleep(5000).then(() => 'still open')]), 1006);
    fast.close();
  } finally { await t.close(); }
});

test('rate: more than 100 frames in a second on one /yjs socket closes it with 1008', async () => {
  const t = await boot();
  try {
    const { owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    const code = closeCode(c.ws);
    for (let i = 0; i < 120; i++) c.awareness.setLocalState({ user: { id: owner.user.id, name: 'Owner' }, i });
    assert.equal(await code, 1008);
  } finally { await t.close(); }
});

test('saves are debounced: a burst of edits is written once, 500 ms after the last one', async () => {
  const t = await boot();
  try {
    const { owner, name } = setupProject(t.ctx);
    const saves = countSaves(t.ctx.db);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    // One burst, sent in one tick (well under the frame rate limit).
    c.doc.transact(() => { for (let i = 0; i < 20; i++) files(c).set(`f${i}.txt`, new Y.Text(String(i))); });
    await until(() => saves.n >= 1);
    await sleep(700);
    assert.equal(saves.n, 1);
    c.close();
  } finally { await t.close(); }
});

test('the last client leaving flushes the doc, unloads it from memory, and a restart reads it back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kiln-yjs-'));
  const dbPath = join(dir, 'kiln.db');
  let t = await boot({ dbPath });
  try {
    const { owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    c.doc.transact(() => files(c).set('leave.txt', new Y.Text('flushed on leave')));
    await until(() => t.ctx.services.sync.loadedDocs().includes(name));
    c.close();
    await until(() => !t.ctx.services.sync.loadedDocs().includes(name));
    assert.equal(storedDoc(t.ctx.db, name).getMap('files').get('leave.txt').toString(), 'flushed on leave');
    await t.close();

    t = await boot({ dbPath });
    const r = connectY(t.port, owner.token, name);
    await r.synced;
    assert.equal(text(r, 'leave.txt'), 'flushed on leave');
    r.close();
  } finally { await t.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('compaction: many overwrites leave one merged snapshot with identical content and far fewer bytes than the updates sent', async () => {
  const t = await boot();
  try {
    const { owner, name } = setupProject(t.ctx);
    const c = connectY(t.port, owner.token, name);
    await c.synced;
    let sent = 0;
    c.doc.on('update', (u, origin) => { if (origin !== 'remote') sent += u.length; });
    c.doc.transact(() => files(c).set('main.py', new Y.Text('')));
    const txt = files(c).get('main.py');
    // 150 overwrites in two batches of 75, so the frame rate limit (100 per second) is never reached.
    for (const batch of [0, 1]) {
      for (let i = batch * 75; i < batch * 75 + 75; i++) c.doc.transact(() => { txt.delete(0, txt.length); txt.insert(0, `version ${i} `.repeat(20)); });
      if (batch === 0) await sleep(1100);
    }
    const last = `version 149 `.repeat(20);
    assert.equal(txt.toString(), last);
    // Last client leaving flushes and unloads (no getDoc hold here), so the stored row is exactly the final state.
    c.close();
    await until(() => !t.ctx.services.sync.loadedDocs().includes(name));
    const stored = storedDoc(t.ctx.db, name);
    assert.equal(stored.getMap('files').get('main.py').toString(), last);
    const blob = t.ctx.db.prepare('SELECT length(state) AS n FROM yjs_docs WHERE name = ?').get(name).n;
    assert.ok(blob * 5 < sent, `stored ${blob} bytes vs ${sent} bytes of updates`);
  } finally { await t.close(); }
});

test('idle docs stay loaded while anyone is connected and unload when the last client leaves', async () => {
  const t = await boot();
  try {
    const { owner, editor, name } = setupProject(t.ctx);
    const a = connectY(t.port, owner.token, name);
    const b = connectY(t.port, editor.token, name);
    await Promise.all([a.synced, b.synced]);
    assert.ok(t.ctx.services.sync.loadedDocs().includes(name));
    a.close();
    await sleep(100);
    assert.ok(t.ctx.services.sync.loadedDocs().includes(name), 'still loaded for b');
    b.close();
    await until(() => !t.ctx.services.sync.loadedDocs().includes(name));
  } finally { await t.close(); }
});

test('an Editor update that adds an invalid file key is refused before it is applied or relayed, and the socket closes 1003', async () => {
  const t = await boot();
  try {
    const { pid, owner, editor, name } = setupProject(t.ctx);
    const o = connectY(t.port, owner.token, name);
    const e = connectY(t.port, editor.token, name);
    await Promise.all([o.synced, e.synced]);
    e.doc.transact(() => files(e).set('../evil.txt', new Y.Text('x')));
    assert.equal(await closeCode(e.ws), 1003);
    // The owner, who is connected, never sees the key; the stored and live docs never have it.
    await sleep(100);
    assert.equal(files(o).has('../evil.txt'), false);
    assert.equal((await t.ctx.services.sync.getProjectFiles(pid)).has('../evil.txt'), false);
    o.close();
  } finally { await t.close(); }
});

test('a legacy project doc with an invalid key is repaired on load and persisted without it', async () => {
  const t = await boot();
  try {
    const { pid, name } = setupProject(t.ctx);
    const legacy = new Y.Doc();
    legacy.transact(() => { legacy.getMap('files').set('../old.txt', new Y.Text('bad')); legacy.getMap('files').set('keep.txt', new Y.Text('good')); });
    t.ctx.db.prepare('INSERT INTO yjs_docs (name, state, updated_at) VALUES (?,?,?)').run(name, Y.encodeStateAsUpdate(legacy), Date.now());
    const files2 = await t.ctx.services.sync.getProjectFiles(pid);
    assert.deepEqual([...files2], [['keep.txt', 'good']]);
    await until(() => !storedDoc(t.ctx.db, name).getMap('files').has('../old.txt'));
    assert.equal(storedDoc(t.ctx.db, name).getMap('files').get('keep.txt').toString(), 'good');
  } finally { await t.close(); }
});

test('an Editor update that would push the project past its text cap is refused with 1009 and not applied', async () => {
  const t = await boot({ realtime: { maxDocText: 3_500_000 } });
  try {
    const { pid, editor, name } = setupProject(t.ctx);
    const e = connectY(t.port, editor.token, name);
    await e.synced;
    const chunk = 'a'.repeat(1_000_000);
    const code = closeCode(e.ws);
    // Four separate transactions, so four updates of about 1 MB each.
    for (let i = 0; i < 4; i++) e.doc.transact(() => files(e).set(`big${i}.txt`, new Y.Text(chunk)));
    assert.equal(await code, 1009);
    const files3 = await t.ctx.services.sync.getProjectFiles(pid);
    assert.deepEqual([...files3.keys()].sort(), ['big0.txt', 'big1.txt', 'big2.txt']);
    const total = [...files3.values()].reduce((n, v) => n + v.length, 0);
    assert.ok(total <= 3_500_000, `project text ${total}`);
  } finally { await t.close(); }
});

test('the cap counts the whole doc: nested maps in a project doc and any scene doc are refused with 1009', async () => {
  const t = await boot({ realtime: { maxDocText: 3_500_000 } });
  try {
    const { pid, editor, name } = setupProject(t.ctx);
    const big = 'a'.repeat(1_000_000);
    const e = connectY(t.port, editor.token, name);
    await e.synced;
    const code = closeCode(e.ws);
    for (let i = 0; i < 4; i++) e.doc.transact(() => files(e).set(`blob${i}`, new Y.Map([['body', big]])));
    assert.equal(await code, 1009);
    assert.equal((await t.ctx.services.sync.getDoc(name)).getMap('files').size, 3, 'the refused update is not applied');
    const s = connectY(t.port, editor.token, `scene:${pid}`);
    await s.synced;
    const scode = closeCode(s.ws);
    for (let i = 0; i < 4; i++) s.doc.transact(() => s.doc.getMap('objects').set(`o${i}`, new Y.Map([['blob', big]])));
    assert.equal(await scode, 1009);
  } finally { await t.close(); }
});

test('awareness changes made within one 50 ms window reach a client in one frame, with the final state', async () => {
  const t = await boot();
  try {
    const { owner, editor, name } = setupProject(t.ctx);
    const a = connectY(t.port, owner.token, name);
    const b = connectY(t.port, editor.token, name);
    await Promise.all([a.synced, b.synced]);
    await sleep(100);
    let frames = 0;
    b.ws.on('message', (d, isBinary) => { if (isBinary && d[0] === 1) frames++; }); // message type 1 = awareness
    for (let i = 0; i < 20; i++) a.awareness.setLocalState({ user: { id: owner.user.id, name: 'Owner' }, i });
    await until(() => [...b.awareness.getStates().values()].some((s) => s.i === 19));
    await sleep(100);
    assert.equal(frames, 1);
    a.close(); b.close();
  } finally { await t.close(); }
});

test('presence and file counts are bounded independently of text size', { timeout: 10000 }, async () => {
  const t = await boot();
  try {
    const { name, viewer, editor } = setupProject(t.ctx);
    const v = connectY(t.port, viewer.token, name);
    await v.synced;
    const closed = closeCode(v.ws);
    v.awareness.setLocalState({ note: 'x'.repeat(8192) });
    assert.equal(await closed, 1009);
    const e = connectY(t.port, editor.token, name);
    await e.synced;
    const refused = closeCode(e.ws);
    e.doc.transact(() => {
      for (let i = 0; i < 2001; i++) files(e).set('empty' + i, new Y.Text());
    });
    assert.equal(await refused, 1009);
    assert.equal((await t.ctx.services.sync.getDoc(name)).getMap('files').size, 0);
  } finally { await t.close(); }
});

test('a transient autosave failure retries without another edit', { timeout: 15000 }, async () => {
  const t = await boot();
  try {
    const { name, editor } = setupProject(t.ctx);
    const e = connectY(t.port, editor.token, name);
    await e.synced;
    const db = t.ctx.db;
    const prepare = db.prepare.bind(db);
    let failed = false;
    db.prepare = sql => {
      if (!failed && sql.startsWith('INSERT INTO yjs_docs')) {
        failed = true;
        throw new Error('temporary test failure');
      }
      return prepare(sql);
    };
    files(e).set('saved.js', new Y.Text('ok'));
    await until(() => storedDoc(db, name)?.getMap('files').get('saved.js')?.toString() === 'ok', 12000);
    assert.equal(failed, true);
  } finally { await t.close(); }
});
