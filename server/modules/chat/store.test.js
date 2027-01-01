import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../../lib/db.js';
import { coreMigrations } from '../../lib/core-schema.js';
import { makeUser, makeProject, addMember } from '../../test/fixtures.js';
import { createChatStore, migrations } from './store.js';

// Fresh in-memory DB per test. Date.now is frozen: messages posted without tick() share a timestamp,
// which also exercises the rowid tie-break in pagination.
function setup() {
  let now = 1_800_000_000_000;
  mock.method(Date, 'now', () => now);
  const db = openDb(':memory:');
  migrate(db, coreMigrations);
  migrate(db, migrations);
  return {
    db, store: createChatStore(db),
    tick: (ms = 1000) => { now += ms; },
    close: () => { mock.restoreAll(); db.close(); },
  };
}

// Project with owner (Owner), editor (Editor), viewer (Viewer); outsider is in no project.
function scene(db) {
  const owner = makeUser(db, 'Olga Owner').user;
  const editor = makeUser(db, 'Ed Editor').user;
  const viewer = makeUser(db, 'Vera Viewer').user;
  const outsider = makeUser(db, 'Otto Outsider').user;
  const project = makeProject(db, owner.id, 'demo');
  addMember(db, project, editor.id, 'Editor');
  addMember(db, project, viewer.id, 'Viewer');
  return { owner, editor, viewer, outsider, project };
}

const general = (store, project, userId) => store.listChannels(project, userId)[0];

test('migration chat-005 joins every current member to existing public channels, but not to private ones', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const pub = store.createChannel({ projectId: s.project, name: 'random', createdBy: s.owner.id });
    const priv = store.createChannel({ projectId: s.project, name: 'vault', isPrivate: true, createdBy: s.owner.id });
    db.prepare('DELETE FROM channel_members WHERE channel_id = ?').run(pub.id); // the state before chat-005
    db.exec(migrations.find((m) => m.id === 'chat-005').sql);
    const joined = (id) => db.prepare('SELECT user_id FROM channel_members WHERE channel_id = ? ORDER BY user_id').all(id).map((r) => r.user_id);
    assert.deepEqual(joined(pub.id), [s.owner.id, s.editor.id, s.viewer.id].sort());
    assert.deepEqual(joined(priv.id), [s.owner.id]);
  } finally { t.close(); }
});

test('general is created once for a project with no channels, owned by the project owner', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const list = store.listChannels(s.project, s.viewer.id);
    assert.deepEqual(list.map((c) => c.name), ['general']);
    assert.equal(list[0].createdBy, s.owner.id);
    assert.equal(list[0].isPrivate, false);
    assert.deepEqual([...list[0].memberIds].sort(), [s.owner.id, s.viewer.id].sort()); // the creator, then each member who lists it
    assert.equal(store.listChannels(s.project, s.owner.id).length, 1);
    assert.equal(store.listChannels(s.project, s.editor.id).length, 1);
  } finally { t.close(); }
});

test('non-members get 404 for project channels and their messages', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const g = general(store, s.project, s.owner.id);
    assert.throws(() => store.listChannels(s.project, s.outsider.id), { status: 404 });
    assert.throws(() => store.getChannel(g.id, s.outsider.id), { status: 404 });
    assert.equal(store.canAccess(g.id, s.outsider.id), false);
    assert.equal(store.canPost(g.id, s.outsider.id), false);
    assert.throws(() => store.addMessage({ channelId: g.id, userId: s.outsider.id, body: 'hi' }), { status: 404 });
  } finally { t.close(); }
});

test('viewers can post in public channels but cannot create channels', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const g = general(store, s.project, s.owner.id);
    assert.equal(store.canPost(g.id, s.viewer.id), true);
    assert.equal(store.addMessage({ channelId: g.id, userId: s.viewer.id, body: 'hello' }).body, 'hello');
    assert.throws(() => store.createChannel({ projectId: s.project, name: 'dev', createdBy: s.viewer.id }), { status: 403 });
    assert.equal(store.createChannel({ projectId: s.project, name: 'dev', createdBy: s.editor.id }).name, 'dev');
  } finally { t.close(); }
});

test('private channels are hidden until a member adds you', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    general(store, s.project, s.owner.id);
    const secret = store.createChannel({ projectId: s.project, name: 'secret', isPrivate: true, createdBy: s.editor.id, memberIds: [] });
    assert.deepEqual(secret.memberIds, [s.editor.id]);
    assert.equal(secret.isPrivate, true);
    assert.deepEqual(store.listChannels(s.project, s.owner.id).map((c) => c.name), ['general']);
    assert.throws(() => store.getChannel(secret.id, s.owner.id), { status: 404 });
    assert.throws(() => store.createChannel({ projectId: s.project, name: 'bad', isPrivate: true, createdBy: s.editor.id, memberIds: [s.outsider.id] }), { status: 400 });

    assert.throws(() => store.addMember(secret.id, s.owner.id, s.owner.id), { status: 404 });
    assert.throws(() => store.addMember(secret.id, s.outsider.id, s.editor.id), { status: 400 });
    const added = store.addMember(secret.id, s.owner.id, s.editor.id);
    assert.deepEqual(added.memberIds.sort(), [s.owner.id, s.editor.id].sort());
    assert.deepEqual(store.listChannels(s.project, s.owner.id).map((c) => c.name).sort(), ['general', 'secret']);
    assert.throws(() => store.addMember(general(store, s.project, s.owner.id).id, s.viewer.id, s.owner.id), { status: 400 });
  } finally { t.close(); }
});

test('private channel membership: only the creator or a project Admin adds people, not any member who can read it', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const secret = store.createChannel({ projectId: s.project, name: 'secret', isPrivate: true, createdBy: s.owner.id, memberIds: [s.editor.id] });
    // The editor can read #secret (they were added), but did not create it and is not an Admin: they must not widen it.
    assert.throws(() => store.addMember(secret.id, s.viewer.id, s.editor.id), { status: 403 });
    assert.deepEqual(store.getChannel(secret.id, s.editor.id).memberIds.sort(), [s.owner.id, s.editor.id].sort());
    assert.throws(() => store.getChannel(secret.id, s.viewer.id), { status: 404 });
    // The creator (and any project Admin) may add.
    assert.ok(store.addMember(secret.id, s.viewer.id, s.owner.id).memberIds.includes(s.viewer.id));
  } finally { t.close(); }
});

test('sending is limited to 30 messages per user per 10 seconds, over REST and WS alike (both call addMessage)', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const g = general(store, s.project, s.owner.id);
    for (let i = 0; i < 30; i++) store.addMessage({ channelId: g.id, userId: s.editor.id, body: `m${i}` });
    assert.throws(() => store.addMessage({ channelId: g.id, userId: s.editor.id, body: 'one too many' }), { status: 429 });
    // Another member is not affected by this member's burst.
    assert.equal(store.addMessage({ channelId: g.id, userId: s.viewer.id, body: 'fine' }).body, 'fine');
    t.tick(10_000);
    assert.equal(store.addMessage({ channelId: g.id, userId: s.editor.id, body: 'after the window' }).body, 'after the window');
  } finally { t.close(); }
});

test('a DM needs a shared project right now: someone removed from the project loses their DMs, a self-note keeps working', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    general(store, s.project, s.owner.id);
    const dm = store.openDm(s.editor.id, s.viewer.id);
    const note = store.openDm(s.viewer.id, s.viewer.id);
    store.addMessage({ channelId: dm.id, userId: s.editor.id, body: 'before removal' });
    db.prepare('DELETE FROM members WHERE project_id = ? AND user_id = ?').run(s.project, s.viewer.id);
    assert.throws(() => store.listMessages(dm.id, s.viewer.id), { status: 404 }, 'the removed member must not read the DM');
    assert.throws(() => store.addMessage({ channelId: dm.id, userId: s.viewer.id, body: 'still here?' }), { status: 404 });
    assert.equal(store.listMessages(note.id, s.viewer.id).length, 0, 'a self-note needs no project');
  } finally { t.close(); }
});

test('posting in a 50-member project prepares no statements, and text without @ skips the mention scan', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const people = [];
    for (let i = 0; i < 47; i++) {
      const u = makeUser(db, `Member${i} Person`).user;
      addMember(db, s.project, u.id, 'Editor');
      people.push(u);
    }
    const g = general(store, s.project, s.owner.id);
    const spy = mock.method(db, 'prepare');
    store.addMessage({ channelId: g.id, userId: s.owner.id, body: 'no mention in this text' });
    assert.equal(spy.mock.callCount(), 0, 'a post must not prepare statements per call or per member');
    const m = store.addMessage({ channelId: g.id, userId: s.owner.id, body: 'hi @Member7 and @member8, welcome' });
    assert.equal(spy.mock.callCount(), 0);
    assert.deepEqual([...m.mentions].sort(), [people[7].id, people[8].id].sort());
  } finally { t.close(); }
});

test('join and leave follow channel type', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const g = general(store, s.project, s.owner.id);
    assert.equal(store.join(g.id, s.viewer.id).id, g.id);
    assert.throws(() => store.leave(g.id, s.viewer.id), { status: 400 });

    const secret = store.createChannel({ projectId: s.project, name: 'secret', isPrivate: true, createdBy: s.editor.id });
    assert.throws(() => store.join(secret.id, s.viewer.id), { status: 404 });
    assert.throws(() => store.join(secret.id, s.editor.id), { status: 403 });
    assert.deepEqual(store.leave(secret.id, s.editor.id).memberIds, []);
    assert.throws(() => store.getChannel(secret.id, s.editor.id), { status: 404 });
  } finally { t.close(); }
});

test('DMs need a shared project, are idempotent and named after the other person', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    assert.throws(() => store.openDm(s.owner.id, s.outsider.id), { status: 403 });
    assert.throws(() => store.openDm(s.owner.id, 'u_missing'), { status: 404 });

    const dm = store.openDm(s.owner.id, s.editor.id);
    assert.equal(dm.kind, 'dm');
    assert.equal(dm.projectId, null);
    assert.equal(dm.isPrivate, true);
    assert.equal(dm.name, 'Ed Editor');
    assert.deepEqual(dm.memberIds.sort(), [s.owner.id, s.editor.id].sort());
    assert.equal(store.openDm(s.editor.id, s.owner.id).id, dm.id);
    assert.equal(store.openDm(s.editor.id, s.owner.id).name, 'Olga Owner');
    assert.equal(store.openDm(s.owner.id, s.editor.id).id, dm.id);

    assert.equal(store.canAccess(dm.id, s.viewer.id), false);
    assert.throws(() => store.getChannel(dm.id, s.viewer.id), { status: 404 });
    assert.deepEqual(store.listDms(s.owner.id).map((c) => c.id), [dm.id]);
    assert.deepEqual(store.listDms(s.viewer.id), []);

    const note = store.openDm(s.outsider.id, s.outsider.id);
    assert.deepEqual(note.memberIds, [s.outsider.id]);
    assert.equal(note.name, 'Otto Outsider');
    assert.equal(store.openDm(s.outsider.id, s.outsider.id).id, note.id);
  } finally { t.close(); }
});

test('threads are one level deep and count replies', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const g = general(store, s.project, s.owner.id);
    const root = store.addMessage({ channelId: g.id, userId: s.owner.id, body: 'root' });
    t.tick();
    const r1 = store.addMessage({ channelId: g.id, userId: s.editor.id, body: 'first', parentId: root.id });
    t.tick();
    const r2 = store.addMessage({ channelId: g.id, userId: s.viewer.id, body: 'second', parentId: root.id });
    assert.equal(r1.parentId, root.id);

    assert.throws(() => store.addMessage({ channelId: g.id, userId: s.owner.id, body: 'nested', parentId: r1.id }), { status: 400 });
    const random = store.createChannel({ projectId: s.project, name: 'random', createdBy: s.editor.id });
    assert.throws(() => store.addMessage({ channelId: random.id, userId: s.owner.id, body: 'x', parentId: root.id }), { status: 400 });
    assert.throws(() => store.addMessage({ channelId: g.id, userId: s.owner.id, body: 'x', parentId: 'm_nope' }), { status: 400 });

    const listed = store.listMessages(g.id, s.owner.id);
    assert.deepEqual(listed.map((m) => m.id), [root.id]);
    assert.equal(listed[0].replyCount, 2);
    assert.equal(listed[0].lastReplyAt, r2.createdAt);
    assert.deepEqual(store.listThread(root.id, s.viewer.id).map((m) => m.body), ['first', 'second']);
    assert.throws(() => store.listThread(r1.id, s.owner.id), { status: 400 });
  } finally { t.close(); }
});

test('replying to a deleted message is rejected', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const g = general(store, s.project, s.owner.id);
    const root = store.addMessage({ channelId: g.id, userId: s.owner.id, body: 'root' });
    store.deleteMessage(root.id, s.owner.id);
    assert.throws(() => store.addMessage({ channelId: g.id, userId: s.editor.id, body: 'late', parentId: root.id }), { status: 400 });
  } finally { t.close(); }
});

test('mentions match first or full names case-insensitively on word boundaries', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const g = general(store, s.project, s.owner.id);
    const m = store.addMessage({ channelId: g.id, userId: s.owner.id, body: 'ping @ed and @OLGA OWNER, not @Otto or @Edward or mail ed@ed.dev' });
    assert.deepEqual(m.mentions.sort(), [s.owner.id, s.editor.id].sort());

    const edited = store.editMessage(m.id, s.owner.id, 'now only @vera');
    assert.deepEqual(edited.mentions, [s.viewer.id]);
    assert.notEqual(edited.editedAt, null);

    const dm = store.openDm(s.owner.id, s.editor.id);
    assert.deepEqual(store.addMessage({ channelId: dm.id, userId: s.owner.id, body: 'hey @Ed, @Vera' }).mentions, [s.editor.id]);
  } finally { t.close(); }
});

test('mentions only include people who can see the channel', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const secret = store.createChannel({ projectId: s.project, name: 'secret', isPrivate: true, createdBy: s.editor.id, memberIds: [s.owner.id] });
    const m = store.addMessage({ channelId: secret.id, userId: s.editor.id, body: 'ping @Vera and @Olga' });
    assert.deepEqual(m.mentions, [s.owner.id]);
    assert.deepEqual(store.editMessage(m.id, s.editor.id, 'ping @Vera again').mentions, []);
  } finally { t.close(); }
});

test('editing is author-only and deleting is author or project Admin', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const admin = makeUser(db, 'Ada Admin').user;
    addMember(db, s.project, admin.id, 'Admin');
    const g = general(store, s.project, s.owner.id);
    const m = store.addMessage({ channelId: g.id, userId: s.editor.id, body: 'typo' });

    assert.throws(() => store.editMessage(m.id, s.owner.id, 'fixed'), { status: 403 });
    assert.throws(() => store.editMessage(m.id, s.outsider.id, 'fixed'), { status: 404 });
    assert.throws(() => store.editMessage(m.id, s.editor.id, '   '), { status: 400 });
    assert.equal(store.editMessage(m.id, s.editor.id, 'fixed').body, 'fixed');

    assert.throws(() => store.deleteMessage(m.id, s.viewer.id), { status: 403 });
    assert.equal(store.deleteMessage(m.id, admin.id).deleted, true);
    const tomb = store.getMessage(m.id, s.owner.id);
    assert.equal(tomb.body, '');
    assert.deepEqual(tomb.mentions, []);
    assert.throws(() => store.editMessage(m.id, s.editor.id, 'back'), { status: 400 });
    assert.equal(store.deleteMessage(m.id, s.editor.id).deleted, true);

    const own = store.addMessage({ channelId: g.id, userId: s.viewer.id, body: 'mine' });
    assert.equal(store.deleteMessage(own.id, s.viewer.id).deleted, true);
  } finally { t.close(); }
});

test('message bodies and kinds are validated', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const g = general(store, s.project, s.owner.id);
    const post = (extra) => store.addMessage({ channelId: g.id, userId: s.owner.id, ...extra });
    assert.throws(() => post({ body: '' }), { status: 400 });
    assert.throws(() => post({ body: '  \n ' }), { status: 400 });
    assert.throws(() => post({ body: 'x'.repeat(8001) }), { status: 400 });
    assert.equal(post({ body: 'x'.repeat(8000) }).body.length, 8000);
    assert.throws(() => post({ body: 'a', kind: 'markdown' }), { status: 400 });
    const code = post({ body: 'let x = 1', kind: 'code', lang: 'js' });
    assert.deepEqual([code.kind, code.lang], ['code', 'js']);
    const plain = post({ body: 'text', lang: 'js' });
    assert.equal(plain.lang, null);
    assert.equal(store.getMessage(code.id, s.viewer.id).body, 'let x = 1');
    assert.throws(() => store.getMessage(code.id, s.outsider.id), { status: 404 });
  } finally { t.close(); }
});

test('channel names are unique per project and must be slugs', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    for (const name of ['Bad Name', 'UPPER', '-lead', '', 'x'.repeat(81)]) {
      assert.throws(() => store.createChannel({ projectId: s.project, name, createdBy: s.owner.id }), { status: 400 });
    }
    assert.equal(store.createChannel({ projectId: s.project, name: 'dev_ops-1', createdBy: s.owner.id }).name, 'dev_ops-1');
    assert.throws(() => store.createChannel({ projectId: s.project, name: 'dev_ops-1', createdBy: s.owner.id }), { status: 400 });
    const other = makeProject(db, s.owner.id, 'other');
    assert.equal(store.createChannel({ projectId: other, name: 'dev_ops-1', createdBy: s.owner.id }).name, 'dev_ops-1');
  } finally { t.close(); }
});

test('private names do not affect public creation or renaming', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    general(store, s.project, s.owner.id);
    store.createChannel({ projectId: s.project, name: 'layoffs', isPrivate: true, createdBy: s.editor.id, memberIds: [] });
    store.createChannel({ projectId: s.project, name: 'open', createdBy: s.editor.id });
    const failure = (fn) => { try { fn(); return null; } catch (e) { return [e.status, e.message]; } };
    const create = (name) => failure(() => store.createChannel({ projectId: s.project, name, createdBy: s.owner.id }));
    assert.equal(create('layoffs'), null);
    store.createChannel({ projectId: s.project, name: 'hidden', isPrivate: true, createdBy: s.editor.id });
    assert.deepEqual(create('open'), [400, '#open is not available']);
    const rename = failure(() => store.updateChannel(store.createChannel({ projectId: s.project, name: 'mine', createdBy: s.owner.id }).id, s.owner.id, { name: 'hidden' }));
    assert.equal(rename, null);
  } finally { t.close(); }
});

test('the migration drops private-channel rows of people who are no longer in the project', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    general(store, s.project, s.owner.id);
    const secret = store.createChannel({ projectId: s.project, name: 'secret', isPrivate: true, createdBy: s.editor.id, memberIds: [s.viewer.id] });
    db.prepare('DELETE FROM members WHERE project_id = ? AND user_id = ?').run(s.project, s.viewer.id); // a removal from before the fix
    db.exec(migrations[1].sql);
    assert.equal(db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(secret.id, s.viewer.id), undefined);
    assert.ok(db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(secret.id, s.editor.id));
  } finally { t.close(); }
});

test('channel edits: creator or project Admin, slugs unique, DMs read-only', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const admin = makeUser(db, 'Ada Admin').user;
    addMember(db, s.project, admin.id, 'Admin');
    const g = general(store, s.project, s.owner.id);
    const dev = store.createChannel({ projectId: s.project, name: 'dev', createdBy: s.editor.id });

    assert.throws(() => store.updateChannel(g.id, s.editor.id, { name: 'lobby' }), { status: 403 });
    assert.throws(() => store.updateChannel(dev.id, s.viewer.id, { topic: 'x' }), { status: 403 });
    assert.throws(() => store.updateChannel(dev.id, s.editor.id, { name: 'general' }), { status: 400 });
    assert.throws(() => store.updateChannel(dev.id, s.editor.id, { name: 'Dev' }), { status: 400 });
    const renamed = store.updateChannel(dev.id, s.editor.id, { name: 'build', topic: 'CI and builds' });
    assert.deepEqual([renamed.name, renamed.topic], ['build', 'CI and builds']);
    assert.equal(store.updateChannel(g.id, admin.id, { topic: 'Start here' }).topic, 'Start here');
    // #general is found by name for auto-join and leave rules, so it keeps its name (same name is a no-op).
    assert.throws(() => store.updateChannel(g.id, admin.id, { name: 'lobby' }), { status: 400 });
    assert.equal(store.updateChannel(g.id, admin.id, { name: 'general' }).name, 'general');

    const dm = store.openDm(s.owner.id, s.editor.id);
    assert.throws(() => store.updateChannel(dm.id, s.owner.id, { name: 'x' }), { status: 400 });
  } finally { t.close(); }
});

test('pagination returns newest-first pages in oldest-first order', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const g = general(store, s.project, s.owner.id);
    for (const body of ['m1', 'm2', 'm3', 'm4', 'm5']) store.addMessage({ channelId: g.id, userId: s.owner.id, body });
    const first = store.listMessages(g.id, s.viewer.id, { limit: 2 });
    assert.deepEqual(first.map((m) => m.body), ['m4', 'm5']);
    const second = store.listMessages(g.id, s.viewer.id, { limit: 2, before: first[0].id });
    assert.deepEqual(second.map((m) => m.body), ['m2', 'm3']);
    const third = store.listMessages(g.id, s.viewer.id, { limit: 2, before: second[0].id });
    assert.deepEqual(third.map((m) => m.body), ['m1']);
    assert.equal(store.listMessages(g.id, s.viewer.id).length, 5);
    assert.throws(() => store.listMessages(g.id, s.viewer.id, { limit: 101 }), { status: 400 });
    assert.throws(() => store.listMessages(g.id, s.viewer.id, { limit: 0 }), { status: 400 });
    assert.throws(() => store.listMessages(g.id, s.viewer.id, { limit: 1.5 }), { status: 400 });
    assert.throws(() => store.listMessages(g.id, s.viewer.id, { before: 'm_missing' }), { status: 400 });
    assert.throws(() => store.listMessages(g.id, s.outsider.id), { status: 404 });
  } finally { t.close(); }
});

test('unread counts skip own messages and deleted ones, and reset on markRead', () => {
  const t = setup();
  try {
    const { db, store } = t;
    const s = scene(db);
    const g = general(store, s.project, s.owner.id);
    const dm = store.openDm(s.owner.id, s.editor.id);
    store.addMessage({ channelId: g.id, userId: s.owner.id, body: 'a' });
    store.addMessage({ channelId: g.id, userId: s.owner.id, body: 'b' });
    store.addMessage({ channelId: dm.id, userId: s.owner.id, body: 'dm' });
    t.tick();

    assert.deepEqual(store.unreadCounts(s.editor.id), { [g.id]: 2, [dm.id]: 1 });
    assert.deepEqual(store.unreadCounts(s.owner.id), { [g.id]: 0, [dm.id]: 0 });
    assert.equal(store.listChannels(s.project, s.editor.id)[0].unread, 2);

    assert.deepEqual(store.markRead(g.id, s.editor.id, Date.now()), { channelId: g.id, lastReadAt: Date.now() });
    assert.equal(store.unreadCounts(s.editor.id)[g.id], 0);
    t.tick();

    const reply = store.addMessage({ channelId: g.id, userId: s.owner.id, body: 'reply', parentId: store.listMessages(g.id, s.owner.id)[1].id });
    assert.equal(store.unreadCounts(s.editor.id)[g.id], 1);
    store.deleteMessage(reply.id, s.owner.id);
    assert.equal(store.unreadCounts(s.editor.id)[g.id], 0);

    t.tick();
    store.addMessage({ channelId: g.id, userId: s.viewer.id, body: 'from viewer' });
    store.markRead(g.id, s.editor.id, Date.now() - 60_000);
    assert.equal(store.unreadCounts(s.editor.id)[g.id], 1);
    store.markRead(g.id, s.editor.id, Date.now() + 999_999);
    assert.equal(store.unreadCounts(s.editor.id)[g.id], 0);

    assert.throws(() => store.markRead(g.id, s.outsider.id), { status: 404 });
    assert.throws(() => store.markRead(g.id, s.viewer.id, -1), { status: 400 });
    assert.deepEqual(store.unreadCounts(s.outsider.id), {});
  } finally { t.close(); }
});
