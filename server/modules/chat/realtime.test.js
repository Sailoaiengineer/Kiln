import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember, wsClient } from '../../test/helpers.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Two members (Ann owns the project, Ben is an Editor) and one outsider, with a public #general and a private #secret that only Ann can see.
async function setup() {
  const t = await boot();
  const { db } = t.ctx;
  const chat = t.ctx.services.chat;
  const a = makeUser(db, 'Ann Owner');
  const b = makeUser(db, 'Ben Editor');
  const x = makeUser(db, 'Xan Outsider');
  const projectId = makeProject(db, a.user.id);
  addMember(db, projectId, b.user.id, 'Editor');
  const general = chat.listChannels(projectId, a.user.id)[0].id;
  const secret = chat.createChannel({ projectId, name: 'secret', isPrivate: true, createdBy: a.user.id }).id;
  const clients = [];
  const connect = async (u) => { const c = wsClient(t.port, u.token); clients.push(c); await c.opened; return c; };
  const close = async () => { for (const c of clients) c.close(); await t.close(); };
  return { t, db, chat, a, b, x, projectId, general, secret, connect, close };
}

// Records every push a client gets, so a test can assert on what did not arrive.
const record = (c) => { const log = []; c.ws.on('message', (d) => log.push(JSON.parse(d.toString()))); return log; };

test('subscribe: accessible channels subscribe, private and non-member channels are denied; unsubscribe stops pushes', async () => {
  const s = await setup();
  try {
    const ann = await s.connect(s.a); const ben = await s.connect(s.b); const xan = await s.connect(s.x);
    const annReply = await ann.request({ t: 'chat.subscribe', channelIds: [s.general, s.secret] });
    assert.deepEqual([annReply.t, annReply.subscribed, annReply.denied], ['chat.subscribe.ok', [s.general, s.secret], []]);
    const benReply = await ben.request({ t: 'chat.subscribe', channelIds: [s.general, s.secret] });
    assert.deepEqual([benReply.subscribed, benReply.denied], [[s.general], [s.secret]]);
    const xanReply = await xan.request({ t: 'chat.subscribe', channelIds: [s.general] });
    assert.deepEqual([xanReply.subscribed, xanReply.denied], [[], [s.general]]);

    const un = await ben.request({ t: 'chat.unsubscribe', channelIds: [s.general] });
    assert.deepEqual(un.unsubscribed, [s.general]);
    const benLog = record(ben);
    await ann.request({ t: 'chat.send', channelId: s.general, body: 'after unsubscribe' });
    await sleep(100);
    assert.equal(benLog.some((m) => m.t === 'chat.message'), false);
  } finally { await s.close(); }
});

test('send: subscribers get the canonical chat.message, the sender gets .ok with its clientId', async () => {
  const s = await setup();
  try {
    const ann = await s.connect(s.a); const ben = await s.connect(s.b);
    await ann.request({ t: 'chat.subscribe', channelIds: [s.general] });
    await ben.request({ t: 'chat.subscribe', channelIds: [s.general] });
    const ack = await ann.request({ t: 'chat.send', channelId: s.general, body: 'hello', clientId: 'tmp-1' });
    assert.equal(ack.t, 'chat.send.ok');
    const retry = await ann.request({ t: 'chat.send', channelId: s.general, body: 'hello', clientId: 'tmp-1' });
    assert.equal(retry.message.id, ack.message.id);
    assert.equal(ack.clientId, 'tmp-1');
    assert.equal(ack.message.body, 'hello');
    const push = await ben.next('chat.message');
    assert.deepEqual(push, { t: 'chat.message', channelId: s.general, message: ack.message });
    assert.deepEqual(
      { userId: push.message.userId, kind: push.message.kind, parentId: push.message.parentId, deleted: push.message.deleted },
      { userId: s.a.user.id, kind: 'text', parentId: null, deleted: false },
    );
  } finally { await s.close(); }
});

test('thread reply: the reply reaches the channel and chat.thread moves the parent count', async () => {
  const s = await setup();
  try {
    const ann = await s.connect(s.a); const ben = await s.connect(s.b);
    await ann.request({ t: 'chat.subscribe', channelIds: [s.general] });
    await ben.request({ t: 'chat.subscribe', channelIds: [s.general] });
    const parent = await ann.request({ t: 'chat.send', channelId: s.general, body: 'topic' });
    const reply = await ben.request({ t: 'chat.send', channelId: s.general, body: 're: topic', parentId: parent.message.id });
    assert.equal(reply.t, 'chat.send.ok');
    assert.equal(reply.message.parentId, parent.message.id);
    const thread = await ann.next((m) => m.t === 'chat.thread' && m.parentId === parent.message.id);
    assert.equal(thread.channelId, s.general);
    assert.equal(thread.replyCount, 1);
  } finally { await s.close(); }
});

test('edit and delete broadcast to subscribers and refuse non-authors', async () => {
  const s = await setup();
  try {
    const ann = await s.connect(s.a); const ben = await s.connect(s.b);
    await ann.request({ t: 'chat.subscribe', channelIds: [s.general] });
    await ben.request({ t: 'chat.subscribe', channelIds: [s.general] });
    const { message } = await ann.request({ t: 'chat.send', channelId: s.general, body: 'draft' });

    const edited = await ann.request({ t: 'chat.edit', messageId: message.id, body: 'final' });
    assert.equal(edited.t, 'chat.edit.ok');
    assert.equal(edited.message.body, 'final');
    assert.ok(edited.message.editedAt);
    const editPush = await ben.next('chat.message.edited');
    assert.equal(editPush.message.body, 'final');

    const hijack = await ben.request({ t: 'chat.edit', messageId: message.id, body: 'hijack' });
    assert.equal(hijack.t, 'chat.edit.error');
    assert.equal(hijack.status, 403);

    const deleted = await ann.request({ t: 'chat.delete', messageId: message.id });
    assert.equal(deleted.t, 'chat.delete.ok');
    assert.equal(deleted.message.deleted, true);
    const delPush = await ben.next('chat.message.deleted');
    assert.equal(delPush.messageId, message.id);

    const second = await ann.request({ t: 'chat.send', channelId: s.general, body: 'to delete' });
    const denied = await ben.request({ t: 'chat.delete', messageId: second.message.id });
    assert.equal(denied.t, 'chat.delete.error');
    assert.equal(denied.status, 403);
  } finally { await s.close(); }
});

test('delete: an Admin can delete another member\'s thread reply over WS and the parent count drops', async () => {
  const s = await setup();
  try {
    const adm = makeUser(s.db, 'Ada Admin');
    addMember(s.db, s.projectId, adm.user.id, 'Admin');
    const ann = await s.connect(s.a); const ben = await s.connect(s.b); const ada = await s.connect(adm);
    for (const c of [ann, ben, ada]) await c.request({ t: 'chat.subscribe', channelIds: [s.general] });
    const parent = await ann.request({ t: 'chat.send', channelId: s.general, body: 'thread root' });
    const reply = await ben.request({ t: 'chat.send', channelId: s.general, body: 'a reply', parentId: parent.message.id });
    const del = await ada.request({ t: 'chat.delete', messageId: reply.message.id });
    assert.equal(del.t, 'chat.delete.ok');
    assert.equal(del.message.deleted, true);
    const push = await ann.next((m) => m.t === 'chat.message.deleted' && m.messageId === reply.message.id);
    assert.equal(push.parentId, parent.message.id);
    const thread = await ann.next((m) => m.t === 'chat.thread' && m.parentId === parent.message.id && m.replyCount === 0);
    assert.equal(thread.channelId, s.general);
  } finally { await s.close(); }
});

test('delete: a thread reply whose author has since left the private channel can still be deleted by a member', async () => {
  const s = await setup();
  try {
    s.chat.addMember(s.secret, s.b.user.id, s.a.user.id);
    const ann = await s.connect(s.a); const ben = await s.connect(s.b);
    await ann.request({ t: 'chat.subscribe', channelIds: [s.secret] });
    const parent = await ann.request({ t: 'chat.send', channelId: s.secret, body: 'private root' });
    const reply = await ben.request({ t: 'chat.send', channelId: s.secret, body: 'private reply', parentId: parent.message.id });
    assert.equal(reply.t, 'chat.send.ok');
    s.chat.leave(s.secret, s.b.user.id);
    const del = await ann.request({ t: 'chat.delete', messageId: reply.message.id });
    assert.equal(del.t, 'chat.delete.ok');
    const thread = await ann.next((m) => m.t === 'chat.thread' && m.parentId === parent.message.id && m.replyCount === 0);
    assert.equal(thread.channelId, s.secret);
  } finally { await s.close(); }
});

test('typing: one broadcast per user and channel inside 2 s, never echoed to the sender, nothing stored', async () => {
  const s = await setup();
  try {
    const ann = await s.connect(s.a); const ben = await s.connect(s.b);
    await ann.request({ t: 'chat.subscribe', channelIds: [s.general] });
    await ben.request({ t: 'chat.subscribe', channelIds: [s.general] });
    const annLog = record(ann); const benLog = record(ben);

    ann.send({ t: 'chat.typing', channelId: s.general });
    ann.send({ t: 'chat.typing', channelId: s.general });
    // Same socket, so the sentinel is processed after both typing events and reaches Ben after any typing broadcast.
    await ann.request({ t: 'chat.send', channelId: s.general, body: 'sentinel' });
    await ben.next((m) => m.t === 'chat.message' && m.message.body === 'sentinel');
    const typing = benLog.filter((m) => m.t === 'chat.typing');
    assert.equal(typing.length, 1);
    assert.deepEqual(typing[0], { t: 'chat.typing', channelId: s.general, parentId: null, userId: s.a.user.id });
    assert.equal(annLog.some((m) => m.t === 'chat.typing'), false);

    await ben.next('chat.typing'); // consume the first broadcast so the next wait only sees a new one
    await sleep(2100);
    ann.send({ t: 'chat.typing', channelId: s.general });
    await ben.next('chat.typing');
  } finally { await s.close(); }
});

test('typing from a user without access is refused with 404', async () => {
  const s = await setup();
  try {
    const xan = await s.connect(s.x);
    const r = await xan.request({ t: 'chat.typing', channelId: s.general });
    assert.equal(r.t, 'chat.typing.error');
    assert.equal(r.status, 404);
  } finally { await s.close(); }
});

test('read: marks the channel read, tells the channel, and returns the user unread counts', async () => {
  const s = await setup();
  try {
    const ann = await s.connect(s.a); const ben = await s.connect(s.b);
    await ann.request({ t: 'chat.subscribe', channelIds: [s.general] });
    await ben.request({ t: 'chat.subscribe', channelIds: [s.general] });
    await ann.request({ t: 'chat.send', channelId: s.general, body: 'one' });
    await ann.request({ t: 'chat.send', channelId: s.general, body: 'two' });
    assert.equal(s.chat.unreadCounts(s.b.user.id)[s.general], 2);

    const r = await ben.request({ t: 'chat.read', channelId: s.general });
    assert.equal(r.t, 'chat.read.ok');
    assert.equal(r.unread[s.general], 0);
    const push = await ann.next('chat.read');
    assert.deepEqual([push.channelId, push.userId], [s.general, s.b.user.id]);
  } finally { await s.close(); }
});

test('revoke: a removed member cannot send or type, and stops receiving the project channels', async () => {
  const s = await setup();
  try {
    const ann = await s.connect(s.a); const ben = await s.connect(s.b);
    await ann.request({ t: 'chat.subscribe', channelIds: [s.general] });
    await ben.request({ t: 'chat.subscribe', channelIds: [s.general] });
    const benLog = record(ben);

    s.db.prepare('DELETE FROM members WHERE project_id = ? AND user_id = ?').run(s.projectId, s.b.user.id);
    s.t.ctx.services.chatRealtime.revoke(s.b.user.id, s.projectId);

    const send = await ben.request({ t: 'chat.send', channelId: s.general, body: 'still here?' });
    assert.equal(send.t, 'chat.send.error');
    assert.equal(send.status, 404);
    const typing = await ben.request({ t: 'chat.typing', channelId: s.general });
    assert.equal(typing.status, 404);

    const ok = await ann.request({ t: 'chat.send', channelId: s.general, body: 'members only' });
    assert.equal(ok.t, 'chat.send.ok');
    await sleep(100);
    assert.equal(benLog.some((m) => m.t === 'chat.message' && m.message.body === 'members only'), false);
  } finally { await s.close(); }
});

test('revoke: a removed member stops receiving live DM pushes too', async () => {
  const s = await setup();
  try {
    const dm = s.chat.openDm(s.a.user.id, s.b.user.id);
    const ann = await s.connect(s.a); const ben = await s.connect(s.b);
    await ann.request({ t: 'chat.subscribe', channelIds: [dm.id] });
    await ben.request({ t: 'chat.subscribe', channelIds: [dm.id] });
    const benLog = record(ben);

    s.db.prepare('DELETE FROM members WHERE project_id = ? AND user_id = ?').run(s.projectId, s.b.user.id);
    s.t.ctx.services.chatRealtime.revoke(s.b.user.id, s.projectId);

    const ok = await ann.request({ t: 'chat.send', channelId: dm.id, body: 'private to Ann and Ben' });
    assert.equal(ok.t, 'chat.send.error', 'Ann cannot write to a DM with someone who no longer shares a project');
    await sleep(100);
    assert.equal(benLog.some((m) => m.t === 'chat.message' && m.message.body === 'private to Ann and Ben'), false);
  } finally { await s.close(); }
});

test('malformed payloads get a 400 error reply', async () => {
  const s = await setup();
  try {
    const ann = await s.connect(s.a);
    const bodyId = (await ann.request({ t: 'chat.send', channelId: s.general, body: 'seed' })).message.id;
    const cases = [
      { t: 'chat.subscribe', channelIds: 'general' },
      { t: 'chat.subscribe' },
      { t: 'chat.subscribe', channelIds: Array(201).fill(s.general) },
      { t: 'chat.unsubscribe', channelIds: [42] },
      { t: 'chat.send', body: 'no channel' },
      { t: 'chat.send', channelId: 7, body: 'x' },
      { t: 'chat.send', channelId: s.general, body: 'x', clientId: 5 },
      { t: 'chat.send', channelId: s.general, body: 'x', parentId: 9 },
      { t: 'chat.send', channelId: s.general, body: 'x', kind: 'video' },
      { t: 'chat.send', channelId: s.general, body: '   ' },
      { t: 'chat.edit', messageId: bodyId, body: 3 },
      { t: 'chat.delete' },
      { t: 'chat.read', channelId: s.general, at: 'soon' },
      { t: 'chat.typing' },
      { t: 'chat.bogus' },
    ];
    for (const msg of cases) {
      const r = await ann.request(msg);
      assert.ok(r.t.endsWith('.error'), `${msg.t} should fail: ${JSON.stringify(r)}`);
      assert.equal(r.status, 400, `${msg.t} ${JSON.stringify(msg).slice(0, 80)}: ${r.error}`);
    }
  } finally { await s.close(); }
});
