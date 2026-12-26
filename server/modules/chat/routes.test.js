import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember, wsClient } from '../../test/helpers.js';

// Project demo: Olga (Owner), Ed and Eve (Editors), Vera (Viewer), Ada (Admin). Otto is in no project.
async function scene() {
  const t = await boot();
  const { db } = t.ctx;
  const people = { owner: makeUser(db, 'Olga Owner'), editor: makeUser(db, 'Ed Editor'), editor2: makeUser(db, 'Eve Editor'), viewer: makeUser(db, 'Vera Viewer'), admin: makeUser(db, 'Ada Admin'), outsider: makeUser(db, 'Otto Outsider') };
  const projectId = makeProject(db, people.owner.user.id, 'demo');
  addMember(db, projectId, people.editor.user.id, 'Editor');
  addMember(db, projectId, people.editor2.user.id, 'Editor');
  addMember(db, projectId, people.viewer.user.id, 'Viewer');
  addMember(db, projectId, people.admin.user.id, 'Admin');
  const sockets = [];
  // Connects over /ws, optionally subscribes through the real chat.subscribe, and returns the client.
  const connect = async (who, channelIds = []) => {
    const ws = wsClient(t.port, people[who].token);
    sockets.push(ws);
    await ws.opened;
    if (channelIds.length) assert.deepEqual((await ws.request({ t: 'chat.subscribe', channelIds })).denied, []);
    return ws;
  };
  const channelsPath = `/api/chat/projects/${projectId}/channels`;
  const createChannel = async (who, body) => {
    const r = await t.api('POST', channelsPath, body, people[who].token);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  const post = async (who, channelId, body) => {
    const r = await t.api('POST', `/api/chat/channels/${channelId}/messages`, body, people[who].token);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  return { ...t, people, projectId, connect, createChannel, post, close: async () => { sockets.forEach((s) => s.close()); await t.close(); } };
}

function run(name, fn) {
  test(name, async () => {
    const s = await scene();
    try { await fn(s); } finally { await s.close(); }
  });
}

run('every chat route requires sign-in', async ({ api, projectId, createChannel }) => {
  const channel = await createChannel('owner', { name: 'random' });
  assert.equal((await api('GET', '/api/chat/unread')).status, 401);
  assert.equal((await api('GET', `/api/chat/projects/${projectId}/channels`)).status, 401);
  assert.equal((await api('POST', `/api/chat/channels/${channel.id}/messages`, { body: 'x' })).status, 401);
  assert.equal((await api('GET', '/api/chat/dms')).status, 401);
});

run('listing channels: members see #general (created once), non-members get 404', async ({ api, projectId, people }) => {
  const first = await api('GET', `/api/chat/projects/${projectId}/channels`, undefined, people.viewer.token);
  assert.equal(first.status, 200);
  assert.deepEqual(first.data.map((c) => c.name), ['general']);
  const again = await api('GET', `/api/chat/projects/${projectId}/channels`, undefined, people.viewer.token);
  assert.equal(again.data.length, 1);
  assert.equal((await api('GET', `/api/chat/projects/${projectId}/channels`, undefined, people.outsider.token)).status, 404);
});

run('creating channels: Editor+ only, creator comes from the session, field types checked', async ({ api, projectId, people, createChannel }) => {
  const made = await createChannel('editor', { name: 'random', topic: 'Misc', createdBy: people.outsider.user.id });
  assert.equal(made.name, 'random');
  assert.equal(made.createdBy, people.editor.user.id);
  assert.equal((await api('POST', `/api/chat/projects/${projectId}/channels`, { name: 'nope' }, people.viewer.token)).status, 403);
  assert.equal((await api('POST', `/api/chat/projects/${projectId}/channels`, { name: 'Bad Name' }, people.owner.token)).status, 400);
  assert.equal((await api('POST', `/api/chat/projects/${projectId}/channels`, { name: 'ok', isPrivate: 'yes' }, people.owner.token)).status, 400);
  assert.equal((await api('POST', `/api/chat/projects/${projectId}/channels`, { name: 'ok', memberIds: 'x' }, people.owner.token)).status, 400);
});

run('editing a channel: creator or project Admin only', async ({ api, people, createChannel }) => {
  const channel = await createChannel('editor', { name: 'random' });
  const path = `/api/chat/channels/${channel.id}`;
  assert.equal((await api('PATCH', path, { topic: 'x' }, people.editor2.token)).status, 403);
  assert.equal((await api('PATCH', path, { topic: 'x' }, people.outsider.token)).status, 404);
  const byAdmin = await api('PATCH', path, { topic: 'Ship notes' }, people.admin.token);
  assert.equal(byAdmin.status, 200);
  assert.equal(byAdmin.data.topic, 'Ship notes');
  const byCreator = await api('PATCH', path, { name: 'chatter' }, people.editor.token);
  assert.equal(byCreator.data.name, 'chatter');
});

run('joining and leaving public channels; #general cannot be left', async ({ api, people, projectId, createChannel }) => {
  const first = await api('GET', `/api/chat/projects/${projectId}/channels`, undefined, people.viewer.token); // creates and joins #general
  assert.deepEqual(first.data.map((c) => c.name), ['general']);
  const channel = await createChannel('owner', { name: 'random' });
  assert.equal((await api('POST', `/api/chat/channels/${channel.id}/join`, undefined, people.viewer.token)).status, 200);
  assert.equal((await api('POST', `/api/chat/channels/${channel.id}/leave`, undefined, people.viewer.token)).status, 200);
  const listed = await api('GET', `/api/chat/projects/${projectId}/channels`, undefined, people.viewer.token);
  assert.deepEqual(listed.data.map((c) => c.name), ['general']);
  const general = (await api('GET', `/api/chat/projects/${projectId}/channels`, undefined, people.owner.token)).data[0];
  assert.equal(general.name, 'general');
  assert.equal((await api('POST', `/api/chat/channels/${general.id}/leave`, undefined, people.owner.token)).status, 400);
});

run('browse: public channels the user has not joined, with topic and members; private channels never', async ({ api, projectId, people, createChannel }) => {
  const random = await createChannel('owner', { name: 'random', topic: 'off topic' });
  await createChannel('owner', { name: 'secret', isPrivate: true });
  const browse = `/api/chat/projects/${projectId}/channels/browse`;
  const seen = await api('GET', browse, undefined, people.viewer.token);
  assert.equal(seen.status, 200);
  assert.deepEqual(seen.data.map((c) => c.name), ['random']);
  assert.deepEqual([seen.data[0].topic, seen.data[0].memberIds], ['off topic', [people.owner.user.id]]);
  assert.equal('unread' in seen.data[0], false);
  assert.equal((await api('GET', browse, undefined, people.outsider.token)).status, 404);
  await api('POST', `/api/chat/channels/${random.id}/join`, undefined, people.viewer.token);
  assert.deepEqual((await api('GET', browse, undefined, people.viewer.token)).data, []);
  assert.equal((await api('GET', `/api/chat/projects/${projectId}/channels`, undefined, people.viewer.token)).data.some((c) => c.name === 'random'), true);
  const vault = await createChannel('owner', { name: 'vault', isPrivate: true });
  assert.equal((await api('POST', `/api/chat/channels/${vault.id}/join`, undefined, people.editor.token)).status, 404); // not a member: cannot even see it
});

run('joining and leaving a public channel reaches the other members live; the member count follows', async ({ ctx, people, projectId, createChannel, connect, api }) => {
  const channel = await createChannel('owner', { name: 'random' });
  const ownerWs = await connect('owner');
  ctx.hub.subscribe([...ctx.hub.clients].find((c) => c.user.id === people.owner.user.id), `project:${projectId}`);
  await api('POST', `/api/chat/channels/${channel.id}/join`, undefined, people.editor.token);
  const joined = await ownerWs.next((m) => m.t === 'chat.channel' && m.channel.id === channel.id && m.channel.memberIds.includes(people.editor.user.id));
  assert.equal(joined.channel.memberIds.length, 2);
  await api('POST', `/api/chat/channels/${channel.id}/leave`, undefined, people.editor.token);
  const left = await ownerWs.next((m) => m.t === 'chat.channel' && m.channel.id === channel.id && !m.channel.memberIds.includes(people.editor.user.id));
  assert.deepEqual(left.channel.memberIds, [people.owner.user.id]);
});

run('removing a private member: creator or Admin only, the removed member loses access live', async ({ api, people, createChannel, connect }) => {
  const secret = await createChannel('owner', { name: 'secret', isPrivate: true, memberIds: [people.editor.user.id, people.admin.user.id] });
  const path = (userId) => `/api/chat/channels/${secret.id}/members/${userId}`;
  assert.equal((await api('DELETE', path(people.editor2.user.id), undefined, people.editor.token)).status, 403);
  assert.equal((await api('DELETE', path(people.editor.user.id), undefined, people.outsider.token)).status, 404);
  assert.equal((await api('DELETE', path(people.outsider.user.id), undefined, people.owner.token)).status, 400);
  const editorWs = await connect('editor', [secret.id]);
  const removed = await api('DELETE', path(people.editor.user.id), undefined, people.admin.token);
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  assert.equal(removed.data.memberIds.includes(people.editor.user.id), false);
  const pushed = await editorWs.next((m) => m.t === 'chat.channel' && m.channel.id === secret.id);
  assert.equal(pushed.channel.memberIds.includes(people.editor.user.id), false);
  assert.equal((await api('GET', `/api/chat/channels/${secret.id}/messages`, undefined, people.editor.token)).status, 404);
  await api('POST', `/api/chat/channels/${secret.id}/messages`, { body: 'after removal' }, people.owner.token);
  await assert.rejects(editorWs.next('chat.message', 200));
  assert.equal((await api('DELETE', path(people.admin.user.id), undefined, people.owner.token)).status, 200);
});

run('a public channel has no explicit member removal', async ({ api, people, createChannel }) => {
  const random = await createChannel('owner', { name: 'random' });
  assert.equal((await api('DELETE', `/api/chat/channels/${random.id}/members/${people.owner.user.id}`, undefined, people.owner.token)).status, 400);
});

run('private channels: only members can read; adding and leaving members', async ({ api, people, createChannel }) => {
  const secret = await createChannel('owner', { name: 'secret', isPrivate: true, memberIds: [people.editor.user.id] });
  assert.equal(secret.isPrivate, true);
  assert.deepEqual([...secret.memberIds].sort(), [people.owner.user.id, people.editor.user.id].sort());
  const messages = `/api/chat/channels/${secret.id}/messages`;
  assert.equal((await api('GET', messages, undefined, people.editor2.token)).status, 404);
  const listed = await api('GET', `/api/chat/projects/${secret.projectId}/channels`, undefined, people.editor2.token);
  assert.equal(listed.data.some((c) => c.name === 'secret'), false);
  const added = await api('POST', `/api/chat/channels/${secret.id}/members`, { userId: people.editor2.user.id }, people.owner.token);
  assert.equal(added.status, 200);
  assert.equal(added.data.memberIds.includes(people.editor2.user.id), true);
  assert.equal((await api('GET', messages, undefined, people.editor2.token)).status, 200);
  assert.equal((await api('POST', `/api/chat/channels/${secret.id}/members`, { userId: people.outsider.user.id }, people.owner.token)).status, 400);
  assert.equal((await api('POST', `/api/chat/channels/${secret.id}/leave`, undefined, people.editor2.token)).status, 200);
  assert.equal((await api('GET', messages, undefined, people.editor2.token)).status, 404);
});

run('removing a member drops their private-channel access for good; re-adding them does not restore it', async ({ api, ctx, people, projectId, createChannel }) => {
  const secret = await createChannel('admin', { name: 'secret', isPrivate: true, memberIds: [people.editor.user.id] });
  const removed = await api('DELETE', `/api/projects/${projectId}/members/${people.editor.user.id}`, undefined, people.owner.token);
  assert.equal(removed.status, 200);
  assert.equal(ctx.db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(secret.id, people.editor.user.id), undefined);
  // A rename by an Admin still works after the removal (the channel's push goes to the remaining members only).
  const renamed = await api('PATCH', `/api/chat/channels/${secret.id}`, { topic: 'after removal' }, people.admin.token);
  assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
  assert.equal(renamed.data.memberIds.includes(people.editor.user.id), false);
  addMember(ctx.db, projectId, people.editor.user.id, 'Editor');
  assert.equal((await api('GET', `/api/chat/projects/${projectId}/channels`, undefined, people.editor.token)).data.some((c) => c.name === 'secret'), false);
  assert.equal((await api('GET', `/api/chat/channels/${secret.id}/messages`, undefined, people.editor.token)).status, 404);
});

run('removing a project member also drops their public-channel joins; re-adding them does not restore those', async ({ api, ctx, people, projectId, createChannel }) => {
  const random = await createChannel('owner', { name: 'random' });
  await api('POST', `/api/chat/channels/${random.id}/join`, undefined, people.editor.token);
  assert.equal((await api('DELETE', `/api/projects/${projectId}/members/${people.editor.user.id}`, undefined, people.owner.token)).status, 200);
  assert.equal(ctx.db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(random.id, people.editor.user.id), undefined);
  addMember(ctx.db, projectId, people.editor.user.id, 'Editor');
  assert.equal((await api('GET', `/api/chat/projects/${projectId}/channels`, undefined, people.editor.token)).data.some((c) => c.name === 'random'), false);
  assert.equal((await api('GET', `/api/chat/projects/${projectId}/channels/browse`, undefined, people.editor.token)).data.some((c) => c.name === 'random'), true);
});

run('posting and listing: author from the session, paging, field validation', async ({ api, people, createChannel, post }) => {
  const channel = await createChannel('owner', { name: 'random' });
  const path = `/api/chat/channels/${channel.id}/messages`;
  const m1 = await post('editor', channel.id, { body: 'one', userId: people.owner.user.id });
  assert.equal(m1.userId, people.editor.user.id);
  assert.equal(m1.kind, 'text');
  const m2 = await post('viewer', channel.id, { body: 'two' });
  const m3 = await post('owner', channel.id, { body: 'three' });
  const newest = await api('GET', `${path}?limit=2`, undefined, people.viewer.token);
  assert.deepEqual(newest.data.map((m) => m.id), [m2.id, m3.id]);
  const older = await api('GET', `${path}?limit=2&before=${m2.id}`, undefined, people.viewer.token);
  assert.deepEqual(older.data.map((m) => m.id), [m1.id]);
  assert.equal((await api('GET', `${path}?limit=0`, undefined, people.viewer.token)).status, 400);
  assert.equal((await api('GET', `${path}?limit=abc`, undefined, people.viewer.token)).status, 400);
  assert.equal((await api('POST', path, { body: 5 }, people.viewer.token)).status, 400);
  assert.equal((await api('POST', path, {}, people.viewer.token)).status, 400);
  assert.equal((await api('POST', path, { body: 'x', kind: 'html' }, people.viewer.token)).status, 400);
  const code = await post('owner', channel.id, { body: 'const a = 1', kind: 'code', lang: 'js' });
  assert.equal(code.kind, 'code');
  assert.equal(code.lang, 'js');
  assert.equal((await api('POST', path, { body: 'x', parentId: 5 }, people.viewer.token)).status, 400);
  assert.equal((await api('POST', path, { body: 'x' }, people.outsider.token)).status, 404);
});

run('editing: author only; deleting: author or project Admin', async ({ api, people, createChannel, post }) => {
  const channel = await createChannel('owner', { name: 'random' });
  const mine = await post('editor', channel.id, { body: 'draft' });
  const theirs = await post('owner', channel.id, { body: 'hello' });
  assert.equal((await api('PATCH', `/api/chat/messages/${mine.id}`, { body: 'hack' }, people.owner.token)).status, 403);
  const edited = await api('PATCH', `/api/chat/messages/${mine.id}`, { body: 'final' }, people.editor.token);
  assert.equal(edited.status, 200);
  assert.equal(edited.data.body, 'final');
  assert.notEqual(edited.data.editedAt, null);
  assert.equal((await api('DELETE', `/api/chat/messages/${theirs.id}`, undefined, people.editor2.token)).status, 403);
  assert.equal((await api('DELETE', `/api/chat/messages/${theirs.id}`, undefined, people.viewer.token)).status, 403);
  const removed = await api('DELETE', `/api/chat/messages/${theirs.id}`, undefined, people.admin.token);
  assert.equal(removed.status, 200);
  assert.equal(removed.data.deleted, true);
  assert.equal(removed.data.body, '');
  const list = await api('GET', `/api/chat/channels/${channel.id}/messages`, undefined, people.viewer.token);
  assert.equal(list.data.find((m) => m.id === theirs.id).deleted, true);
});

run('threads: replies stay out of the channel list, thread view, no replies to replies', async ({ api, people, createChannel, post }) => {
  const channel = await createChannel('owner', { name: 'random' });
  const parent = await post('owner', channel.id, { body: 'question?' });
  const reply = await post('editor', channel.id, { body: 'answer', parentId: parent.id });
  assert.equal(reply.parentId, parent.id);
  const top = await api('GET', `/api/chat/channels/${channel.id}/messages`, undefined, people.viewer.token);
  assert.deepEqual(top.data.map((m) => m.id), [parent.id]);
  assert.equal(top.data[0].replyCount, 1);
  const thread = await api('GET', `/api/chat/messages/${parent.id}/thread`, undefined, people.viewer.token);
  assert.equal(thread.status, 200);
  assert.equal(thread.data.parent.id, parent.id);
  assert.deepEqual(thread.data.replies.map((m) => m.id), [reply.id]);
  assert.equal((await api('POST', `/api/chat/channels/${channel.id}/messages`, { body: 'nested', parentId: reply.id }, people.viewer.token)).status, 400);
  assert.equal((await api('GET', `/api/chat/messages/${parent.id}/thread`, undefined, people.outsider.token)).status, 404);
});

run('read marks and unread counts', async ({ api, people, createChannel, post }) => {
  const channel = await createChannel('owner', { name: 'random' });
  await post('owner', channel.id, { body: 'a' });
  await post('owner', channel.id, { body: 'b' });
  assert.equal((await api('GET', '/api/chat/unread', undefined, people.editor.token)).data[channel.id], 2);
  const read = await api('POST', `/api/chat/channels/${channel.id}/read`, {}, people.editor.token);
  assert.equal(read.status, 200);
  assert.equal(typeof read.data.lastReadAt, 'number');
  assert.equal((await api('GET', '/api/chat/unread', undefined, people.editor.token)).data[channel.id], 0);
  assert.equal((await api('POST', `/api/chat/channels/${channel.id}/read`, { at: 'now' }, people.editor.token)).status, 400);
});

run('DMs: need a shared project, idempotent, shown with the other person as the name', async ({ api, people }) => {
  const dm = await api('POST', '/api/chat/dms', { userId: people.editor.user.id }, people.owner.token);
  assert.equal(dm.status, 200);
  assert.equal(dm.data.kind, 'dm');
  assert.equal(dm.data.name, 'Ed Editor');
  const again = await api('POST', '/api/chat/dms', { userId: people.editor.user.id }, people.owner.token);
  assert.equal(again.data.id, dm.data.id);
  const theirs = await api('GET', '/api/chat/dms', undefined, people.editor.token);
  assert.deepEqual(theirs.data.map((c) => [c.id, c.name]), [[dm.data.id, 'Olga Owner']]);
  assert.equal((await api('POST', '/api/chat/dms', { userId: people.outsider.user.id }, people.owner.token)).status, 403);
  assert.equal((await api('POST', '/api/chat/dms', { userId: 'u_missing' }, people.owner.token)).status, 404);
  assert.equal((await api('POST', '/api/chat/dms', {}, people.owner.token)).status, 400);
});

run('realtime: messages, edits and deletes reach subscribers of the channel', async ({ api, people, createChannel, post, connect }) => {
  const channel = await createChannel('owner', { name: 'random' });
  const watcher = await connect('viewer', [channel.id]);
  const msg = await post('owner', channel.id, { body: 'hi all' });
  const created = await watcher.next('chat.message');
  assert.equal(created.channelId, channel.id);
  assert.equal(created.message.id, msg.id);
  await api('PATCH', `/api/chat/messages/${msg.id}`, { body: 'hi again' }, people.owner.token);
  assert.equal((await watcher.next('chat.message.edited')).message.body, 'hi again');
  await api('DELETE', `/api/chat/messages/${msg.id}`, undefined, people.admin.token);
  const gone = await watcher.next('chat.message.deleted');
  assert.equal(gone.messageId, msg.id);
  assert.equal(gone.parentId, null);
});

run('realtime: a mention reaches the mentioned user only, never the author', async ({ createChannel, post, connect }) => {
  const channel = await createChannel('owner', { name: 'random' });
  const author = await connect('owner');
  const mentioned = await connect('editor');
  await post('owner', channel.id, { body: 'hey @Ed take a look' });
  const mention = await mentioned.next('chat.mention');
  assert.equal(mention.channelId, channel.id);
  assert.equal(mention.message.body, 'hey @Ed take a look');
  await assert.rejects(author.next('chat.mention', 200));
});

run('realtime: a mention never reaches someone who cannot read the private channel', async ({ people, createChannel, post, connect }) => {
  const secret = await createChannel('owner', { name: 'secret', isPrivate: true, memberIds: [people.editor.user.id] });
  const outsiderInProject = await connect('editor2');
  await post('owner', secret.id, { body: 'ping @Eve' });
  await assert.rejects(outsiderInProject.next('chat.mention', 200));
});

run('realtime: a thread reply pushes chat.thread with the parent reply count, and deleting it lowers the count', async ({ api, people, createChannel, post, connect }) => {
  const channel = await createChannel('owner', { name: 'random' });
  const watcher = await connect('owner', [channel.id]);
  const parent = await post('owner', channel.id, { body: 'topic' });
  const reply = await post('editor', channel.id, { body: 'reply', parentId: parent.id });
  assert.equal((await watcher.next('chat.message')).message.id, parent.id);
  assert.equal((await watcher.next('chat.message')).message.id, reply.id);
  const thread = await watcher.next('chat.thread');
  assert.deepEqual([thread.parentId, thread.replyCount], [parent.id, 1]);
  assert.equal((await api('DELETE', `/api/chat/messages/${reply.id}`, undefined, people.admin.token)).status, 200);
  assert.equal((await watcher.next('chat.message.deleted')).messageId, reply.id);
  const count = await watcher.next((m) => m.t === 'chat.thread' && m.replyCount === 0);
  assert.equal(count.parentId, parent.id);
});

run('realtime: a DM pushes chat.channel to the other member with their own name and no unread field', async ({ people, connect, api }) => {
  const editorWs = await connect('editor');
  const ownerWs = await connect('owner');
  await api('POST', '/api/chat/dms', { userId: people.editor.user.id }, people.owner.token);
  const forEditor = await editorWs.next('chat.channel');
  assert.equal(forEditor.channel.kind, 'dm');
  assert.equal(forEditor.channel.name, 'Olga Owner');
  assert.equal('unread' in forEditor.channel, false);
  const forOwner = await ownerWs.next('chat.channel');
  assert.equal(forOwner.channel.name, 'Ed Editor');
});

run('realtime: adding a member to a private channel pushes chat.channel to them', async ({ people, createChannel, connect, api }) => {
  const secret = await createChannel('owner', { name: 'secret', isPrivate: true });
  const newcomer = await connect('editor2');
  await api('POST', `/api/chat/channels/${secret.id}/members`, { userId: people.editor2.user.id }, people.owner.token);
  const pushed = await newcomer.next('chat.channel');
  assert.equal(pushed.channel.id, secret.id);
  assert.equal(pushed.channel.memberIds.includes(people.editor2.user.id), true);
});

run('realtime: leaving a private channel drops live pushes for the leaver', async ({ people, createChannel, post, connect, api }) => {
  const secret = await createChannel('owner', { name: 'secret', isPrivate: true, memberIds: [people.editor.user.id] });
  const leaver = await connect('editor', [secret.id]);
  const left = await api('POST', `/api/chat/channels/${secret.id}/leave`, undefined, people.editor.token);
  assert.equal(left.status, 200);
  const pushed = await leaver.next('chat.channel');
  assert.equal(pushed.channel.memberIds.includes(people.editor.user.id), false);
  await post('owner', secret.id, { body: 'after you left' });
  await assert.rejects(leaver.next('chat.message', 200));
});

run('realtime: a read mark pushes chat.read to the channel', async ({ people, createChannel, connect, api }) => {
  const channel = await createChannel('owner', { name: 'random' });
  const ownerWs = await connect('owner', [channel.id]);
  await api('POST', `/api/chat/channels/${channel.id}/read`, {}, people.editor.token);
  const read = await ownerWs.next('chat.read');
  assert.equal(read.userId, people.editor.user.id);
  assert.equal(read.channelId, channel.id);
});

run('realtime: a new or renamed public channel reaches every project member; a private one does not', async ({ ctx, people, projectId, createChannel, connect, api }) => {
  const viewerWs = await connect('viewer');
  // Stands in for the presence join that subscribes clients to project:<id>.
  ctx.hub.subscribe([...ctx.hub.clients].find((c) => c.user.id === people.viewer.user.id), `project:${projectId}`);
  const made = await createChannel('owner', { name: 'random' });
  const created = await viewerWs.next((m) => m.t === 'chat.channel' && m.channel.id === made.id);
  assert.equal(created.channel.name, 'random');
  assert.equal('unread' in created.channel, false);
  await api('PATCH', `/api/chat/channels/${made.id}`, { name: 'chatter' }, people.owner.token);
  assert.equal((await viewerWs.next((m) => m.t === 'chat.channel' && m.channel.id === made.id && m.channel.name === 'chatter')).channel.name, 'chatter');
  await createChannel('owner', { name: 'secret', isPrivate: true });
  await assert.rejects(viewerWs.next((m) => m.t === 'chat.channel' && m.channel.name === 'secret', 200));
});

test('the personal workspace refuses project chat', async () => {
  const t = await boot();
  try {
    const owner = makeUser(t.ctx.db, 'Solo');
    const personal = (await t.api('POST', '/api/projects/personal', undefined, owner.token)).data.id;
    const listed = await t.api('GET', `/api/chat/projects/${personal}/channels`, undefined, owner.token);
    assert.equal(listed.status, 403);
    assert.match(listed.data.error, /Create a project to talk/);
    const created = await t.api('POST', `/api/chat/projects/${personal}/channels`, { name: 'notes' }, owner.token);
    assert.equal(created.status, 403);
  } finally { await t.close(); }
});
