import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChatStore } from './store.js';

const ME = 'me';
const PROJECT = 'p1';

// Fake REST client: routes are matched by method and path pattern.
function fakeApi() {
  const calls = [];
  const routes = [];
  const call = async (method, path, body) => {
    calls.push({ method, path, body });
    const r = routes.find(([m, re]) => m === method && re.test(path));
    if (!r) throw new Error(`no route ${method} ${path}`);
    return r[2](path, body);
  };
  return {
    calls,
    route: (method, re, fn) => routes.push([method, re, fn]),
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b),
    patch: (p, b) => call('PATCH', p, b),
    del: (p) => call('DELETE', p),
  };
}

// Fake realtime: pushes are fired by hand; requests resolve through `reply`.
function fakeRt() {
  const handlers = new Map();
  const requests = [];
  const sent = [];
  const reconnects = [];
  const rt = {
    requests, sent, reconnects,
    reply: async (msg) => ({ t: `${msg.t}.ok`, id: 1, message: null, clientId: msg.clientId }),
    on(t, fn) {
      if (!handlers.has(t)) handlers.set(t, new Set());
      handlers.get(t).add(fn);
      return () => handlers.get(t).delete(fn);
    },
    request(msg) { requests.push(msg); return rt.reply(msg); },
    send(msg) { sent.push(msg); },
    onReconnect(fn) { reconnects.push(fn); return () => {}; },
    push(t, payload) { for (const fn of handlers.get(t) ?? []) fn(payload); },
  };
  return rt;
}

const msg = (id, extra = {}) => ({
  id, channelId: 'c1', parentId: null, userId: 'alex', body: `m ${id}`, kind: 'text', lang: null,
  createdAt: Date.parse('2026-01-01T00:00:00.000Z') + (Number(id.replace(/\D/g, '')) || 0) * 1000,
  editedAt: null, deleted: false, replyCount: 0, lastReplyAt: null, mentions: [], ...extra,
});

function setup() {
  const api = fakeApi();
  const rt = fakeRt();
  let clock = Date.parse('2026-01-02T00:00:00.000Z'); // later than the seeded messages, so sends sort last
  const timers = [];
  const store = createChatStore({
    api, rt, meId: ME, now: () => clock, setTimer: (fn, ms) => timers.push({ fn, ms }),
  });
  const base = {
    channels: [
      { id: 'c1', projectId: PROJECT, kind: 'channel', name: 'general', isPrivate: false, memberIds: [ME], unread: 0 },
      { id: 'c2', projectId: PROJECT, kind: 'channel', name: 'design', isPrivate: true, memberIds: [ME], unread: 0 },
    ],
    dms: [],
    unread: {},
    latest: [msg('m1'), msg('m2')],
  };
  api.route('GET', new RegExp(`/api/chat/projects/${PROJECT}/channels$`), () => base.channels);
  api.route('GET', /\/api\/chat\/dms$/, () => base.dms);
  api.route('GET', /\/api\/chat\/unread$/, () => base.unread);
  api.route('GET', /\/channels\/c\d+\/messages\?limit=/, () => base.latest);
  api.route('GET', /\/channels\/c\d+\/messages\?before=/, () => base.older ?? []);
  api.route('POST', /\/channels\/c\d+\/read$/, () => ({ ok: true }));
  return {
    api, rt, store, timers, base,
    advance: (ms) => { clock += ms; },
  };
}

test('loadProject loads channels, DMs and unread, then subscribes to all of them', async () => {
  const { store, rt, base } = setup();
  base.unread = { c2: 3, 'other-project': 9 };
  await store.loadProject(PROJECT);
  assert.equal(store.state.channels.length, 2);
  assert.equal(store.state.unread.get('c2'), 3);
  assert.equal(store.state.unread.has('other-project'), false);
  assert.equal(store.totalUnread(), 3);
  const sub = rt.requests.find((r) => r.t === 'chat.subscribe');
  assert.deepEqual(sub.channelIds, ['c1', 'c2']);
});

test('optimistic send shows a sending copy, then reconciles with the saved message', async () => {
  const { store, rt } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  let resolveSend;
  const savedMsg = msg('s1', { userId: ME, body: 'hello', channelId: 'c1', createdAt: Date.parse('2026-01-02T00:00:00.500Z') });
  rt.reply = (m) => new Promise((r) => { resolveSend = () => r({ t: 'chat.send.ok', id: 2, message: savedMsg, clientId: m.clientId }); });
  const p = store.send('c1', 'hello');
  const list = store.state.messages.get('c1');
  assert.equal(list.at(-1).status, 'sending');
  assert.equal(list.at(-1).body, 'hello');
  resolveSend();
  const saved = await p;
  assert.equal(saved.id, 's1');
  const after = store.state.messages.get('c1');
  assert.equal(after.filter((m) => m.body === 'hello').length, 1);
  assert.equal(after.at(-1).id, 's1');
  assert.equal(after.at(-1).status, undefined);
});

test('a failed send is marked failed and retry sends it again with the same clientId', async () => {
  const { store, rt } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  rt.reply = async () => { throw new Error('Disconnected'); };
  const first = await store.send('c1', 'retry me');
  assert.equal(first, null);
  const failed = store.state.messages.get('c1').at(-1);
  assert.equal(failed.status, 'failed');
  const clientId = failed.id;

  rt.reply = async (m) => ({ t: 'chat.send.ok', id: 2, message: msg('s9', { userId: ME, body: 'retry me', channelId: 'c1' }), clientId: m.clientId });
  const saved = await store.retry(clientId);
  assert.equal(saved.id, 's9');
  const sends = rt.requests.filter((r) => r.t === 'chat.send');
  assert.equal(sends.length, 2);
  assert.equal(sends[1].clientId, clientId);
  assert.equal(store.state.messages.get('c1').filter((m) => m.body === 'retry me').length, 1);
});

test('a push that beats the .ok reply does not duplicate the message', async () => {
  const { store, rt } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  let finish;
  rt.reply = (m) => new Promise((r) => { finish = () => r({ t: 'chat.send.ok', id: 3, message: msg('s5', { userId: ME, body: 'race', channelId: 'c1' }), clientId: m.clientId }); });
  const p = store.send('c1', 'race');
  // The server pushes the saved message to the sender before the reply arrives. The push is deduped by id;
  // the pending copy stays until the .ok reply names its clientId.
  rt.push('chat.message', { channelId: 'c1', message: msg('s5', { userId: ME, body: 'race' }) });
  assert.equal(store.state.messages.get('c1').filter((m) => m.id === 's5').length, 1);
  finish();
  await p;
  const hits = store.state.messages.get('c1').filter((m) => m.body === 'race');
  assert.equal(hits.length, 1, 'the pending copy is gone once the reply lands');
  assert.equal(hits[0].id, 's5');
  assert.equal(hits[0].status, undefined);
  assert.equal(store.totalUnread(), 0, 'own messages never count as unread');
});

test('the .ok reply arriving before the push is also deduped', async () => {
  const { store, rt } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  rt.reply = async (m) => ({ t: 'chat.send.ok', id: 4, message: msg('s6', { userId: ME, body: 'early', channelId: 'c1' }), clientId: m.clientId });
  await store.send('c1', 'early');
  rt.push('chat.message', { channelId: 'c1', message: msg('s6', { userId: ME, body: 'early' }) });
  assert.equal(store.state.messages.get('c1').filter((m) => m.body === 'early').length, 1);
});

test('pushes dedupe by id and unread counts only non-active, non-own messages', async () => {
  const { store, rt } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');

  rt.push('chat.message', { channelId: 'c2', message: msg('x1', { channelId: 'c2', userId: 'sam' }) });
  rt.push('chat.message', { channelId: 'c2', message: msg('x1', { channelId: 'c2', userId: 'sam' }) });
  assert.equal(store.state.unread.get('c2'), 1, 'a repeated push is not counted twice');
  rt.push('chat.message', { channelId: 'c2', message: msg('x2', { channelId: 'c2', userId: ME }) });
  assert.equal(store.state.unread.get('c2'), 1, 'own message is not unread');

  rt.push('chat.message', { channelId: 'c1', message: msg('y1', { userId: 'sam' }) });
  assert.equal(store.state.unread.get('c1'), undefined, 'active channel stays read');
  assert.ok(store.state.messages.get('c1').some((m) => m.id === 'y1'));

  await store.select('c2');
  assert.equal(store.state.unread.has('c2'), false, 'selecting clears unread');
  assert.equal(store.totalUnread(), 0);

  rt.push('chat.mention', { channelId: 'c1' });
  assert.equal(store.state.mentions.get('c1'), 1, 'mention in an inactive channel is counted');
  await store.select('c1');
  assert.equal(store.state.mentions.has('c1'), false, 'selecting clears mentions');
});

test('chat.read from another of my devices clears unread', async () => {
  const { store, rt } = setup();
  await store.loadProject(PROJECT);
  rt.push('chat.message', { channelId: 'c2', message: msg('x1', { channelId: 'c2', userId: 'sam' }) });
  assert.equal(store.totalUnread(), 1);
  rt.push('chat.read', { channelId: 'c2', userId: ME });
  assert.equal(store.totalUnread(), 0);
});

test('thread replies update the parent reply count and open thread', async () => {
  const { store, rt, api, base } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  const parent = store.state.messages.get('c1')[0];
  base.thread = [msg('r1', { parentId: parent.id, body: 'reply' })];
  api.route('GET', new RegExp(`/api/chat/messages/${parent.id}/thread$`), () => ({ parent, replies: base.thread }));

  await store.openThread(parent.id);
  assert.equal(store.state.openThreadId, parent.id);
  assert.deepEqual(store.state.threads.get(parent.id).map((m) => m.id), ['r1']);

  rt.push('chat.message', { channelId: 'c1', message: msg('r2', { parentId: parent.id, userId: 'sam' }) });
  assert.deepEqual(store.state.threads.get(parent.id).map((m) => m.id), ['r1', 'r2']);
  rt.push('chat.thread', { channelId: 'c1', parentId: parent.id, replyCount: 2, lastReplyAt: Date.parse('2026-01-01T01:00:00.000Z') });
  const updated = store.state.messages.get('c1').find((m) => m.id === parent.id);
  assert.equal(updated.replyCount, 2);
  assert.equal(updated.lastReplyAt, Date.parse('2026-01-01T01:00:00.000Z'));
  assert.equal(store.state.messages.get('c1').length, 2, 'replies stay out of the channel list');

  store.closeThread();
  assert.equal(store.state.openThreadId, null);
});

test('typing shows other users for 4 s and ignores my own typing', async () => {
  const { store, rt, timers, advance } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  rt.push('chat.typing', { channelId: 'c1', parentId: null, userId: 'sam' });
  rt.push('chat.typing', { channelId: 'c1', parentId: null, userId: ME });
  assert.deepEqual(store.typingUsers('c1'), ['sam']);

  advance(3999);
  assert.deepEqual(store.typingUsers('c1'), ['sam']);
  advance(1);
  assert.deepEqual(store.typingUsers('c1'), [], 'expired at 4 s');

  const expiry = timers.at(-1);
  assert.equal(expiry.ms, 4000);
  let fired = 0;
  store.subscribe((reason) => { if (reason === 'typing') fired++; });
  expiry.fn();
  assert.equal(fired, 1, 'expiry notifies typing listeners');
  assert.equal(store.state.typing.has('c1'), false);
});

test('typing in a thread does not show in the channel typing line', async () => {
  const { store, rt } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  rt.push('chat.typing', { channelId: 'c1', parentId: 'm1', userId: 'alex' });
  assert.deepEqual(store.typingUsers('c1'), []);
  rt.push('chat.typing', { channelId: 'c1', parentId: null, userId: 'alex' });
  assert.deepEqual(store.typingUsers('c1'), ['alex']);
});

test('typing signals are sent at most once every 2 s per channel', async () => {
  const { store, rt, advance } = setup();
  await store.loadProject(PROJECT);
  assert.equal(store.typing('c1'), true);
  assert.equal(store.typing('c1'), false);
  advance(1999);
  assert.equal(store.typing('c1'), false);
  advance(1);
  assert.equal(store.typing('c1'), true);
  assert.equal(rt.sent.length, 2);
  assert.deepEqual(rt.sent[0], { t: 'chat.typing', channelId: 'c1', parentId: null });
});

test('reconnect re-subscribes and refetches the active channel without duplicates', async () => {
  const { store, rt, base } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  const subsBefore = rt.requests.filter((r) => r.t === 'chat.subscribe').length;
  base.latest = [msg('m1'), msg('m2'), msg('m3')];
  assert.equal(rt.reconnects.length, 1);
  rt.reconnects[0]();
  await new Promise((r) => setImmediate(r)); // let the refresh chain settle
  assert.equal(rt.requests.filter((r) => r.t === 'chat.subscribe').length, subsBefore + 1);
  assert.deepEqual(store.state.messages.get('c1').map((m) => m.id), ['m1', 'm2', 'm3']);
});

test('loadOlder pages backwards from the oldest message and stops at the end', async () => {
  const { store, api, base } = setup();
  base.latest = Array.from({ length: 50 }, (_, i) => msg(`m${i + 10}`));
  await store.loadProject(PROJECT);
  await store.select('c1');
  assert.equal(store.state.hasMore.get('c1'), true);

  const oldest = store.state.messages.get('c1')[0];
  base.older = [msg('m1'), msg('m2')];
  const got = await store.loadOlder('c1');
  assert.equal(got, 2);
  const beforeCall = api.calls.find((c) => c.path.includes('before='));
  assert.ok(beforeCall.path.includes(`before=${oldest.id}`));
  assert.equal(store.state.hasMore.get('c1'), false, 'a short page means no more history');
  assert.equal(store.state.messages.get('c1').length, 52);
  assert.equal(store.state.messages.get('c1')[0].id, 'm1');

  assert.equal(await store.loadOlder('c1'), 0, 'no request once the start is reached');
});

test('editing and deleting update the message in place', async () => {
  const { store, api } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  api.route('PATCH', /\/api\/chat\/messages\/m2$/, (_, body) => msg('m2', { body: body.body, editedAt: '2026-01-01T02:00:00.000Z' }));
  api.route('DELETE', /\/api\/chat\/messages\/m1$/, () => msg('m1', { deleted: true, body: '' }));

  await store.edit('m2', 'fixed');
  assert.equal(store.state.messages.get('c1').find((m) => m.id === 'm2').body, 'fixed');

  await store.remove('m1');
  const gone = store.state.messages.get('c1').find((m) => m.id === 'm1');
  assert.equal(gone.deleted, true);
  assert.equal(gone.body, '');
});

test('chat.channel adds a channel once and re-subscribes; other projects are ignored', async () => {
  const { store, rt } = setup();
  await store.loadProject(PROJECT);
  const before = rt.requests.length;
  const ch = { id: 'c3', projectId: PROJECT, kind: 'channel', name: 'new', isPrivate: false, memberIds: [ME] };
  rt.push('chat.channel', { channel: ch });
  rt.push('chat.channel', { channel: ch });
  assert.equal(store.state.channels.filter((c) => c.id === 'c3').length, 1);
  assert.equal(rt.requests.length - before, 1, 're-subscribes only for a new channel');
  rt.push('chat.channel', { channel: { ...ch, id: 'c4', projectId: 'elsewhere' } });
  assert.equal(store.state.channels.some((c) => c.id === 'c4'), false);
});

test('a public channel I have not joined stays out of the sidebar, and one I am no longer in leaves it', async () => {
  const { store, rt } = setup();
  await store.loadProject(PROJECT);
  rt.push('chat.channel', { channel: { id: 'c5', projectId: PROJECT, kind: 'channel', name: 'elsewhere', isPrivate: false, memberIds: ['alex'] } });
  assert.equal(store.state.channels.some((c) => c.id === 'c5'), false);
  // Someone removed me from #design (a private channel): the push carries the channel without me.
  await store.select('c2');
  rt.push('chat.channel', { channel: { id: 'c2', projectId: PROJECT, kind: 'channel', name: 'c2/design', isPrivate: true, memberIds: ['alex'] } });
  assert.equal(store.state.channels.some((c) => c.id === 'c2'), false);
  assert.equal(store.state.activeId, null);
});

test('browse lists the project public channels without touching the sidebar', async () => {
  const { store, api } = setup();
  await store.loadProject(PROJECT);
  api.route('GET', new RegExp(`/api/chat/projects/${PROJECT}/channels/browse$`), () => [{ id: 'c5', name: 'random', topic: 'off topic', memberIds: ['alex'] }]);
  const list = await store.browse();
  assert.deepEqual(list.map((c) => [c.name, c.topic, c.memberIds.length]), [['random', 'off topic', 1]]);
  assert.equal(store.state.channels.some((c) => c.id === 'c5'), false);
});

test('join adds the channel to the sidebar, subscribes to it and opens it', async () => {
  const { store, api, rt } = setup();
  await store.loadProject(PROJECT);
  api.route('POST', /\/channels\/c5\/join$/, () => ({ id: 'c5', projectId: PROJECT, kind: 'channel', name: 'random', topic: '', isPrivate: false, memberIds: ['alex', ME] }));
  const ch = await store.join('c5');
  assert.equal(ch.name, 'random');
  assert.equal(store.state.channels.some((c) => c.id === 'c5'), true);
  assert.equal(store.state.activeId, 'c5');
  assert.deepEqual(rt.requests.at(-1).channelIds.includes('c5'), true);
});

test('leave removes the channel at once, and clears the open view if it was open', async () => {
  const { store, api } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  api.route('POST', /\/channels\/c1\/leave$/, () => ({ id: 'c1', projectId: PROJECT, kind: 'channel', name: 'general', isPrivate: false, memberIds: ['alex'] }));
  await store.leave('c1');
  assert.equal(store.state.channels.some((c) => c.id === 'c1'), false);
  assert.equal(store.state.activeId, null);
});

test('leave of #general is refused by the server and the channel stays in the sidebar', async () => {
  const { store, api } = setup();
  await store.loadProject(PROJECT);
  api.route('POST', /\/channels\/c1\/leave$/, () => { throw new Error('#general cannot be left'); });
  await assert.rejects(store.leave('c1'), /cannot be left/);
  assert.equal(store.state.channels.some((c) => c.id === 'c1'), true);
});

test('rename and topic go through PATCH and update the channel in place', async () => {
  const { store, api } = setup();
  await store.loadProject(PROJECT);
  const seen = [];
  api.route('PATCH', /\/channels\/c1$/, (_, body) => { seen.push(body); return { id: 'c1', projectId: PROJECT, kind: 'channel', name: 'general', topic: body.topic, isPrivate: false, memberIds: [ME] }; });
  await store.updateChannel('c1', { topic: 'Ship notes' });
  assert.deepEqual(seen, [{ topic: 'Ship notes' }]);
  assert.equal(store.state.channels.find((c) => c.id === 'c1').topic, 'Ship notes');
});

test('add and remove people on a private channel update its members; removing me drops the channel', async () => {
  const { store, api } = setup();
  await store.loadProject(PROJECT);
  const members = ['alex', ME];
  api.route('POST', /\/channels\/c2\/members$/, (_, body) => { members.push(body.userId); return { id: 'c2', projectId: PROJECT, kind: 'channel', name: 'c2/design', isPrivate: true, memberIds: [...members] }; });
  api.route('DELETE', /\/channels\/c2\/members\/alex$/, () => { members.splice(members.indexOf('alex'), 1); return { id: 'c2', projectId: PROJECT, kind: 'channel', name: 'c2/design', isPrivate: true, memberIds: [...members] }; });
  api.route('DELETE', /\/channels\/c2\/members\/me$/, () => ({ id: 'c2', projectId: PROJECT, kind: 'channel', name: 'c2/design', isPrivate: true, memberIds: ['alex'] }));
  await store.addMember('c2', 'dana');
  assert.deepEqual(store.state.channels.find((c) => c.id === 'c2').memberIds, ['alex', ME, 'dana']);
  await store.removeMember('c2', 'alex');
  assert.deepEqual(store.state.channels.find((c) => c.id === 'c2').memberIds, [ME, 'dana']);
  await store.removeMember('c2', ME);
  assert.equal(store.state.channels.some((c) => c.id === 'c2'), false);
});

test('edit and delete pushes change the stored message and emit messages', async () => {
  const { store, rt } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  rt.push('chat.message.edited', { channelId: 'c1', message: msg('m1', { body: 'changed' }) });
  assert.equal(store.state.messages.get('c1').find((m) => m.id === 'm1').body, 'changed');
  rt.push('chat.message.deleted', { channelId: 'c1', messageId: 'm2', parentId: null });
  assert.equal(store.state.messages.get('c1').find((m) => m.id === 'm2').deleted, true);
});

test('openDm registers the DM, subscribes and opens it', async () => {
  const { store, api, rt } = setup();
  await store.loadProject(PROJECT);
  api.route('POST', /\/api\/chat\/dms$/, (_, body) => ({ id: 'd1', projectId: null, kind: 'dm', name: '', isPrivate: true, memberIds: [ME, body.userId] }));
  api.route('GET', /\/channels\/d1\/messages\?limit=/, () => []);
  const ch = await store.openDm('sam');
  assert.equal(ch.id, 'd1');
  assert.equal(store.state.dms[0].id, 'd1');
  assert.equal(store.state.activeId, 'd1');
  assert.deepEqual(rt.requests.at(-1).channelIds, ['c1', 'c2', 'd1']);
});

test('createChannel adds the channel and opens it', async () => {
  const { store, api } = setup();
  await store.loadProject(PROJECT);
  api.route('POST', new RegExp(`/api/chat/projects/${PROJECT}/channels$`), (_, body) => ({ id: 'c9', projectId: PROJECT, kind: 'channel', name: body.name, topic: '', isPrivate: body.isPrivate, memberIds: [ME] }));
  api.route('GET', /\/channels\/c9\/messages\?limit=/, () => []);
  const ch = await store.createChannel({ name: 'ideas', isPrivate: true });
  assert.equal(ch.name, 'ideas');
  assert.ok(store.state.channels.some((c) => c.id === 'c9'));
  assert.equal(store.state.activeId, 'c9');
});

test('more than 200 channels and DMs are subscribed in batches of 200, so live chat still works', async () => {
  const { store, rt, base } = setup();
  base.channels = Array.from({ length: 150 }, (_, i) => ({ id: `c${i + 1}`, projectId: PROJECT, kind: 'channel', name: `ch-${i}`, isPrivate: false, memberIds: [], unread: 0 }));
  base.dms = Array.from({ length: 80 }, (_, i) => ({ id: `d${i}`, projectId: null, kind: 'dm', memberIds: [], unread: 0 }));
  await store.loadProject(PROJECT);
  const subs = rt.requests.filter((r) => r.t === 'chat.subscribe');
  assert.deepEqual(subs.map((r) => r.channelIds.length), [200, 30]);
  const subscribed = subs.flatMap((r) => r.channelIds);
  assert.equal(new Set(subscribed).size, 230);
  assert.ok(subscribed.includes('d79'));
});

test('a history load that is in flight does not bring back a message deleted or edited while it loaded', async () => {
  const { store, rt, base } = setup();
  await store.loadProject(PROJECT);
  let release;
  base.latest = new Promise((r) => { release = r; }); // the snapshot is taken now, answered later
  const sel = store.select('c1');
  rt.push('chat.message.deleted', { channelId: 'c1', messageId: 'm1', parentId: null });
  rt.push('chat.message.edited', { channelId: 'c1', message: msg('m2', { channelId: 'c1', body: 'v2', editedAt: 5000 }) });
  release([msg('m1'), msg('m2')]);
  await sel;
  const [m1, m2] = store.state.messages.get('c1');
  assert.equal(m1.deleted, true);
  assert.equal(m1.body, '');
  assert.equal(m2.body, 'v2');
});

test('subscribe returns an unsubscribe and dispose stops realtime updates', async () => {
  const { store, rt } = setup();
  await store.loadProject(PROJECT);
  const seen = [];
  const off = store.subscribe((reason) => seen.push(reason));
  rt.push('chat.message', { channelId: 'c2', message: msg('x1', { channelId: 'c2', userId: 'sam' }) });
  assert.ok(seen.includes('unread'));
  off();
  const n = seen.length;
  rt.push('chat.message', { channelId: 'c2', message: msg('x2', { channelId: 'c2', userId: 'sam' }) });
  assert.equal(seen.length, n);
  assert.equal(store.totalUnread(), 2);
  store.dispose();
  rt.push('chat.message', { channelId: 'c2', message: msg('x3', { channelId: 'c2', userId: 'sam' }) });
  assert.equal(store.totalUnread(), 2, 'pushes are ignored after dispose');
});

test('a DM pushed while the initial snapshot is loading survives refresh', async () => {
  const { store, rt } = setup();
  const pending = store.loadProject(PROJECT);
  rt.push('chat.channel', { channel: { id: 'd1', kind: 'dm', name: 'Alex', memberIds: [ME, 'alex'] } });
  await pending;
  assert.deepEqual(store.state.dms.map(d => d.id), ['d1']);
  store.dispose();
});

// Lets every resolved fake promise and the refresh chain behind it run.
const tick = () => new Promise((r) => setImmediate(r));

test('a message that arrives during a refresh is counted for its inactive channel', async () => {
  const { store, rt, base } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  let release;
  base.unread = new Promise((r) => { release = r; }); // the snapshot is taken before the message, answered later
  rt.reconnects[0]();
  rt.push('chat.message', { channelId: 'c2', message: msg('x1', { channelId: 'c2', userId: 'sam' }) });
  base.unread = { c2: 1 }; // the server has the message by the time the next fetch runs
  release({});
  await tick();
  assert.equal(store.state.unread.get('c2'), 1, 'the live message is not wiped by the stale snapshot');
  assert.equal(store.totalUnread(), 1);
});

test('a message in the active channel during a refresh gets no badge', async () => {
  const { store, rt, base } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  let release;
  base.unread = new Promise((r) => { release = r; });
  rt.reconnects[0]();
  rt.push('chat.message', { channelId: 'c1', message: msg('y1', { channelId: 'c1', userId: 'sam' }) });
  base.unread = { c1: 1 }; // the server may still show it until our read mark lands
  release({ c1: 1 });
  await tick();
  assert.equal(store.state.unread.has('c1'), false);
  assert.equal(store.totalUnread(), 0);
});

test('a message the snapshot already counted is not counted twice', async () => {
  const { store, rt, base } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  let release;
  base.unread = new Promise((r) => { release = r; });
  rt.reconnects[0]();
  rt.push('chat.message', { channelId: 'c2', message: msg('x1', { channelId: 'c2', userId: 'sam' }) });
  base.unread = { c2: 1 };
  release({ c2: 1 }); // the snapshot was taken after the message was stored
  await tick();
  assert.equal(store.state.unread.get('c2'), 1);
  assert.equal(store.totalUnread(), 1);
});

test('a mention that arrives during a refresh is kept', async () => {
  const { store, rt, base } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  let release;
  base.unread = new Promise((r) => { release = r; });
  rt.reconnects[0]();
  rt.push('chat.message', { channelId: 'c2', message: msg('x2', { channelId: 'c2', userId: 'sam' }) });
  rt.push('chat.mention', { channelId: 'c2', message: msg('x2', { channelId: 'c2', userId: 'sam' }) });
  base.unread = { c2: 1 };
  release({});
  await tick();
  assert.equal(store.state.mentions.get('c2'), 1);
  assert.equal(store.state.unread.get('c2'), 1);
});

test('a channel created by a push during a refresh keeps its unread count', async () => {
  const { store, rt, base } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  let release;
  base.unread = new Promise((r) => { release = r; });
  rt.reconnects[0]();
  const ch = { id: 'c3', projectId: PROJECT, kind: 'channel', name: 'new', isPrivate: false, memberIds: [ME] };
  rt.push('chat.channel', { channel: ch });
  rt.push('chat.message', { channelId: 'c3', message: msg('z1', { channelId: 'c3', userId: 'sam' }) });
  base.unread = { c3: 1 };
  release({});
  await tick();
  assert.ok(store.state.channels.some((c) => c.id === 'c3'), 'the pushed channel is not dropped');
  assert.equal(store.state.unread.get('c3'), 1);
});

test('overlapping refreshes: an older response that lands after a newer one is ignored', async () => {
  const { store, rt, base } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  let releaseOld, releaseNew;
  base.unread = new Promise((r) => { releaseOld = r; });
  rt.reconnects[0]();
  base.unread = new Promise((r) => { releaseNew = r; });
  rt.reconnects[0]();
  releaseNew({ c2: 1 });
  await tick();
  assert.equal(store.state.unread.get('c2'), 1);
  releaseOld({ c2: 7 });
  await tick();
  assert.equal(store.state.unread.get('c2'), 1, 'the older snapshot is dropped');
});

test('overlapping refreshes: an older response that lands first does not apply either', async () => {
  const { store, rt, base } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  let releaseOld, releaseNew;
  base.unread = new Promise((r) => { releaseOld = r; });
  rt.reconnects[0]();
  base.unread = new Promise((r) => { releaseNew = r; });
  rt.reconnects[0]();
  releaseOld({ c2: 7 });
  await tick();
  assert.equal(store.state.unread.has('c2'), false, 'a superseded refresh applies nothing');
  releaseNew({ c2: 1 });
  await tick();
  assert.equal(store.state.unread.get('c2'), 1);
});

test('under constant traffic the unread refetch stops after 3 tries and keeps the live counts', async () => {
  const { store, rt, base } = setup();
  await store.loadProject(PROJECT);
  await store.select('c1');
  let n = 0;
  // Every snapshot read is followed by a new live message, so no fetch is ever quiet.
  Object.defineProperty(base, 'unread', { get() { n++; rt.push('chat.message', { channelId: 'c2', message: msg('busy' + n, { channelId: 'c2', userId: 'sam' }) }); return {}; } });
  rt.reconnects[0]();
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(n, 3, 'at most 3 snapshot fetches');
  assert.equal(store.state.unread.get('c2'), 3, 'all three live messages are counted');
});
