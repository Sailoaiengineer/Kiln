// Integration test: the chat store against the real server (REST + WebSocket), with two project members.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from '../../server/node_modules/ws/wrapper.mjs';
import { boot, makeUser, makeProject, addMember } from '../../server/test/helpers.js';
import { createChatStore } from './store.js';

// fetch-based REST client with the same method names the store expects.
function restApi(base, token) {
  const call = async (method, path, body) => {
    const r = await fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    const data = text ? JSON.parse(text) : null;
    if (!r.ok) throw Object.assign(new Error(data?.error ?? `Request failed (${r.status})`), { status: r.status });
    return data;
  };
  return {
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b ?? {}),
    patch: (p, b) => call('PATCH', p, b),
    del: (p) => call('DELETE', p),
  };
}

// Realtime adapter over one WebSocket: on / request / send / onReconnect, as the store uses them.
function wsAdapter(url) {
  const ws = new WebSocket(url);
  const listeners = new Map();
  const pending = new Map();
  const inflight = new Set();
  const reconnects = new Set();
  const queue = [];
  let seq = 0;
  let open = false;
  const opened = new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
  ws.on('open', () => {
    open = true;
    for (const fn of reconnects) fn();
    for (const d of queue.splice(0)) ws.send(d);
  });
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    const p = pending.get(m.id);
    if (p && (m.t.endsWith('.ok') || m.t.endsWith('.error'))) {
      pending.delete(m.id);
      if (m.t.endsWith('.ok')) p.resolve(m);
      else p.reject(Object.assign(new Error(m.error), { status: m.status }));
      return;
    }
    for (const fn of listeners.get(m.t) ?? []) fn(m);
  });
  const out = (msg) => { const d = JSON.stringify(msg); if (open) ws.send(d); else queue.push(d); };
  return {
    opened,
    on(t, fn) {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t).add(fn);
      return () => listeners.get(t).delete(fn);
    },
    request(msg, ms = 5000) {
      const id = String(++seq);
      const promise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Timed out')); }, ms);
        pending.set(id, {
          resolve: (m) => { clearTimeout(timer); resolve(m); },
          reject: (e) => { clearTimeout(timer); reject(e); },
        });
      });
      inflight.add(promise);
      promise.then(() => inflight.delete(promise), () => inflight.delete(promise));
      out({ ...msg, id });
      return promise;
    },
    send: out,
    onReconnect(fn) {
      reconnects.add(fn);
      if (open) fn();
      return () => reconnects.delete(fn);
    },
    // Resolves once every request sent so far has been answered (or has failed).
    idle: () => Promise.allSettled([...inflight]),
    close: () => ws.close(),
  };
}

async function waitFor(fn, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const S = {};

function client(srv, user) {
  const api = restApi(srv.base, user.token);
  const rt = wsAdapter(`ws://127.0.0.1:${srv.port}/ws?token=${user.token}`);
  const store = createChatStore({ api, rt, meId: user.user.id });
  return { api, rt, store, user };
}

before(async () => {
  const srv = await boot();
  const alex = makeUser(srv.ctx.db, 'Alex Owner');
  const bo = makeUser(srv.ctx.db, 'Bo Member');
  const pid = makeProject(srv.ctx.db, alex.user.id);
  addMember(srv.ctx.db, pid, bo.user.id, 'Editor');
  Object.assign(S, { srv, pid, a: client(srv, alex), b: client(srv, bo) });
  await Promise.all([S.a.rt.opened, S.b.rt.opened]);
});

after(async () => {
  S.a?.rt.close();
  S.b?.rt.close();
  await S.srv?.close();
});

// presence.join is not in this worktree, so a member's sockets join the project topic on the hub directly.
function joinProjectTopic(srv, user, pid) {
  for (const c of srv.ctx.hub.clients) if (c.user.id === user.user.id) srv.ctx.hub.subscribe(c, `project:${pid}`);
}

const generalId = (store) => store.state.channels.find((c) => c.name === 'general').id;

test('loadProject loads the project channels and subscribes both members', async () => {
  await S.a.store.loadProject(S.pid);
  await S.b.store.loadProject(S.pid);
  for (const { store } of [S.a, S.b]) {
    assert.ok(store.state.channels.some((c) => c.name === 'general'));
    assert.equal(store.state.projectId, S.pid);
  }
  assert.equal(S.a.store.totalUnread(), 0);
});

test('a message sent by one member reaches the other as unread, and selecting clears it on the server', async () => {
  const gid = generalId(S.a.store);
  await S.a.store.select(gid);

  const sent = await S.a.store.send(gid, 'hello from Alex');
  assert.match(sent.id, /^m_/);
  const mine = S.a.store.state.messages.get(gid).find((m) => m.id === sent.id);
  assert.ok(mine, 'the sender sees the saved message');
  assert.equal(mine.status, undefined);
  assert.equal(S.a.store.state.messages.get(gid).filter((m) => m.body === 'hello from Alex').length, 1);

  await waitFor(() => S.b.store.state.unread.get(gid) === 1);
  assert.equal(S.b.store.totalUnread(), 1);

  await S.b.store.select(gid);
  const got = S.b.store.state.messages.get(gid).find((m) => m.body === 'hello from Alex');
  assert.equal(got.userId, S.a.user.user.id);
  assert.equal(S.b.store.totalUnread(), 0);
  await waitFor(async () => (await S.b.api.get('/api/chat/unread'))[gid] === 0);
});

test('while selected, a live message arrives without becoming unread', async () => {
  const gid = generalId(S.a.store);
  await S.a.store.send(gid, 'second message');
  await waitFor(() => S.b.store.state.messages.get(gid).some((m) => m.body === 'second message'));
  assert.equal(S.b.store.state.unread.has(gid), false);
});

test('a thread reply updates the parent reply count for the other member', async () => {
  const gid = generalId(S.a.store);
  const parent = S.b.store.state.messages.get(gid).find((m) => m.body === 'hello from Alex');
  const reply = await S.b.store.send(gid, 'reply from Bo', { parentId: parent.id });
  assert.equal(reply.parentId, parent.id);

  const seen = await waitFor(() => {
    const p = S.a.store.state.messages.get(gid).find((m) => m.id === parent.id);
    return p?.replyCount === 1 && p;
  });
  assert.ok(seen.lastReplyAt > 0);

  await S.a.store.openThread(parent.id);
  const replies = S.a.store.state.threads.get(parent.id);
  assert.deepEqual(replies.map((m) => m.body), ['reply from Bo']);
  assert.equal(S.b.store.state.threads.get(parent.id).filter((m) => m.status).length, 0, 'the sender has no pending reply');
  assert.equal(S.b.store.state.threads.get(parent.id).length, 1);
});

test('openDm creates the DM for both members, and a DM message is unread for the recipient', async () => {
  const dm = await S.a.store.openDm(S.b.user.user.id);
  assert.equal(dm.kind, 'dm');
  assert.equal(dm.name, 'Bo Member', 'a DM is named after the other participant');
  assert.equal(S.a.store.state.activeId, dm.id);
  await waitFor(() => S.b.store.state.dms.some((c) => c.id === dm.id));
  await S.b.rt.idle(); // B's subscription to the new DM is confirmed before A sends

  await S.a.store.send(dm.id, 'dm hi');
  await waitFor(() => S.b.store.state.unread.get(dm.id) === 1);
  assert.equal(S.b.store.state.dms.find((c) => c.id === dm.id).name, 'Alex Owner');
});

test('createChannel creates and opens the channel, rejects a bad name, and the other member sees it live', async () => {
  joinProjectTopic(S.srv, S.b.user, S.pid);
  const ch = await S.a.store.createChannel({ name: 'design' });
  assert.equal(ch.name, 'design');
  assert.equal(S.a.store.state.activeId, ch.id);
  assert.ok(S.a.store.state.channels.some((c) => c.id === ch.id));
  await S.a.store.send(ch.id, 'design kickoff');
  assert.equal(S.a.store.state.messages.get(ch.id).at(-1).body, 'design kickoff');

  // The push reaches B through the project topic, but B has not joined: the channel stays out of B's sidebar and is listed under Browse.
  await S.b.rt.idle();
  assert.equal(S.b.store.state.channels.some((c) => c.id === ch.id), false);
  assert.equal((await S.b.store.browse()).some((c) => c.id === ch.id), true);

  // Joining from Browse adds it to B's sidebar, subscribes B, and later messages arrive live.
  await S.b.store.join(ch.id);
  assert.equal(S.b.store.state.channels.some((c) => c.id === ch.id), true);
  await S.a.store.send(ch.id, 'live to Bo');
  await waitFor(() => S.b.store.state.messages.get(ch.id)?.some((m) => m.body === 'live to Bo'));

  await assert.rejects(S.a.store.createChannel({ name: 'Bad Name' }), (e) => e.status === 400 && /lowercase slug/.test(e.message));
});
