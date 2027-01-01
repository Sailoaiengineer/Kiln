// Runs the provider against the real server (sync module) over a real WebSocket.
// Each "browser tab" is its own instance of provider.js (a separate ESM module instance, so its own doc registry),
// because one instance shares a single Y.Doc per name by design.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember } from '../../server/test/helpers.js';
import { createFile, readFile, filesMap } from './files.js';

// src/api.js reads the token from localStorage and the host from location.
// The token is process-wide here: a socket reconnects with whichever user was set last. Both members are valid for the project.
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const useToken = (token) => store.set('kiln.token', token);

let tabs = 0;
const tab = () => import(`./provider.js?tab=${++tabs}`);

const waitFor = async (pred, ms = 5000) => {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

let app, server, docName, alice, bob, eve;

before(async () => {
  app = await boot();
  server = app.app.server;
  globalThis.location = { protocol: 'http:', host: `127.0.0.1:${app.port}` };
  const db = app.ctx.db;
  alice = makeUser(db, 'Alice');
  bob = makeUser(db, 'Bob');
  eve = makeUser(db, 'Eve'); // not a member
  const projectId = makeProject(db, alice.user.id);
  addMember(db, projectId, bob.user.id, 'Editor');
  docName = `project:${projectId}`;
});

after(() => app.close());

test('two tabs on the same document converge both ways', async () => {
  const t1 = await tab(), t2 = await tab();
  useToken(alice.token);
  const a = t1.openDoc(docName);
  useToken(bob.token);
  const b = t2.openDoc(docName);
  try {
    await Promise.all([a.whenSynced, b.whenSynced]);
    assert.equal(a.status(), 'connected');
    createFile(a.doc, 'src/main.js', 'let x = 1;');
    await waitFor(() => readFile(b.doc, 'src/main.js') === 'let x = 1;');
    filesMap(b.doc).get('src/main.js').insert(0, '// hi\n');
    await waitFor(() => readFile(a.doc, 'src/main.js') === '// hi\nlet x = 1;');
  } finally {
    a.release();
    b.release();
  }
});

test('openDoc is ref-counted: same doc while open, a fresh one after the last release', async () => {
  const t = await tab();
  const a = t.openDoc(docName);
  const b = t.openDoc(docName);
  assert.equal(a.doc, b.doc);
  a.release();
  assert.notEqual(b.awareness.getLocalState(), null); // still open while one handle is left
  b.release();
  b.release(); // idempotent: a second release must not drop a ref someone else holds
  const c = t.openDoc(docName);
  assert.notEqual(c.doc, a.doc);
  c.release();
});

test('awareness: the local user reaches peers and is removed on release', async () => {
  const t1 = await tab(), t2 = await tab();
  useToken(alice.token);
  const user = { id: alice.user.id, name: 'Alice', color: '#F97316' };
  t1.setLocalUser(user);
  t2.setLocalUser(user);
  const a = t1.openDoc(docName);
  const b = t2.openDoc(docName);
  try {
    await waitFor(() => b.awareness.getStates().get(a.awareness.clientID)?.user?.name === 'Alice');
    assert.equal(a.awareness.getLocalState().user.name, 'Alice');
    const aId = a.awareness.clientID;
    a.release();
    await waitFor(() => !b.awareness.getStates().has(aId));
  } finally {
    b.release();
  }
});

test('setLocalUser also updates awareness that is already open', async () => {
  const t = await tab();
  useToken(alice.token);
  const a = t.openDoc(docName);
  try {
    t.setLocalUser({ id: alice.user.id, name: 'Alice Renamed', color: '#60A5FA' });
    assert.deepEqual(a.awareness.getLocalState().user, { id: alice.user.id, name: 'Alice Renamed', color: '#60A5FA' });
  } finally {
    a.release();
  }
});

test('reconnects after the server drops the socket, and resyncs what it missed', async () => {
  const t1 = await tab(), t2 = await tab();
  const sockets = [];
  const keep = (req, socket) => sockets.push(socket);
  server.on('upgrade', keep);
  useToken(alice.token);
  const a = t1.openDoc(docName);
  const seen = [];
  const unsub = a.onStatus((s) => seen.push(s));
  try {
    await a.whenSynced;
    const [aSocket] = sockets.splice(0); // the first upgrade of this test is A's
    aSocket.destroy(); // the server side goes away without a close frame
    await waitFor(() => seen.includes('offline'));
    // Written while A is offline: A must get it through the resync on reconnect.
    useToken(bob.token);
    const b = t2.openDoc(docName);
    try {
      await b.whenSynced;
      createFile(b.doc, 'written-offline.js', 'resynced');
      await waitFor(() => a.status() === 'connected' && readFile(a.doc, 'written-offline.js') === 'resynced', 8000);
      assert.deepEqual(seen.slice(-2), ['connecting', 'connected']);
    } finally {
      b.release();
    }
  } finally {
    unsub();
    a.release();
    server.off('upgrade', keep);
  }
});

test('an edit made offline survives releasing the doc: it reaches the server on reconnect', async () => {
  const t1 = await tab(), t2 = await tab();
  const sockets = [];
  const keep = (req, socket) => sockets.push(socket);
  server.on('upgrade', keep);
  useToken(alice.token);
  const a = t1.openDoc(docName);
  try {
    await a.whenSynced;
    const [aSocket] = sockets.splice(0);
    aSocket.destroy();
    await waitFor(() => a.status() === 'offline');
    createFile(a.doc, 'offline-then-closed.js', 'kept');
    a.release(); // e.g. the person switched project while offline
    useToken(bob.token);
    const b = t2.openDoc(docName);
    try {
      await waitFor(() => readFile(b.doc, 'offline-then-closed.js') === 'kept', 8000);
    } finally { b.release(); }
    const c = t1.openDoc(docName); // drained and destroyed once delivered: a fresh doc
    assert.notEqual(c.doc, a.doc);
    c.release();
  } finally {
    server.off('upgrade', keep);
    useToken(alice.token);
  }
});

test('a non-member is denied (close 4403) and is not retried', async () => {
  const t = await tab();
  useToken(eve.token);
  const e = t.openDoc(docName);
  try {
    await waitFor(() => e.status() === 'denied');
    await new Promise((r) => setTimeout(r, 1500)); // longer than the first backoff step
    assert.equal(e.status(), 'denied');
  } finally {
    e.release();
    useToken(alice.token);
  }
});
