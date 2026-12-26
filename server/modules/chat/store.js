// Chat store: channels, DMs, messages, threads, mentions and read state. Every read and write checks access here.
// Access is decided in SQL once (ACCESS below) so canAccess, lists and unread counts can never disagree.
import { HttpError, str } from '../../lib/http.js';
import { newId, rank, requireRole, roleIn } from '../../lib/access.js';
import { tx } from '../../lib/db.js';
import { createLimiter } from '../../lib/ratelimit.js';

export const migrations = [{
  id: 'chat-001',
  sql: `
  CREATE TABLE channels (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,   -- NULL for DMs
    kind TEXT NOT NULL CHECK (kind IN ('channel','dm')),
    name TEXT NOT NULL,
    topic TEXT NOT NULL DEFAULT '',
    is_private INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    UNIQUE (project_id, name)
  );
  CREATE TABLE channel_members (
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (channel_id, user_id)
  );
  CREATE INDEX channel_members_user ON channel_members(user_id);
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','code')),
    lang TEXT,
    created_at INTEGER NOT NULL,
    edited_at INTEGER,
    deleted INTEGER NOT NULL DEFAULT 0,
    mentions TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX messages_channel_created ON messages(channel_id, created_at);
  CREATE INDEX messages_parent ON messages(parent_id);
  CREATE TABLE reads (
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read_at INTEGER NOT NULL,
    PRIMARY KEY (channel_id, user_id)
  );`,
}, {
  // Private-channel rows of people no longer in the project (removal used to leave them behind).
  id: 'chat-002',
  sql: `DELETE FROM channel_members WHERE (channel_id, user_id) IN (SELECT cm.channel_id, cm.user_id FROM channel_members cm
    JOIN channels c ON c.id = cm.channel_id WHERE c.kind = 'channel' AND c.is_private = 1
    AND NOT EXISTS (SELECT 1 FROM members m WHERE m.project_id = c.project_id AND m.user_id = cm.user_id))`,
}, {
  id: 'chat-003',
  sql: 'ALTER TABLE messages ADD COLUMN client_id TEXT; CREATE UNIQUE INDEX message_request ON messages(user_id, channel_id, client_id) WHERE client_id IS NOT NULL;',
}, {
  // Private names must not reserve a public slug. Keep the existing unique key
  // by giving each private channel an internal name outside the public syntax.
  id: 'chat-004',
  sql: "UPDATE channels SET name = id || '/' || name WHERE is_private = 1 AND kind = 'channel';",
}, {
  // Public channels now record who joined them (Browse and the sidebar need it). Current members keep the ones they see.
  id: 'chat-005',
  sql: "INSERT OR IGNORE INTO channel_members (channel_id, user_id, joined_at) SELECT c.id, m.user_id, c.created_at FROM channels c JOIN members m ON m.project_id = c.project_id WHERE c.kind = 'channel' AND c.is_private = 0;",
}];

const SLUG = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const TOPIC_MAX = 250;
const GENERAL = 'general'; // the default public channel: everyone joins it and nobody can leave it
const PERSONAL_CHAT = 'Create a project to talk with your team.';
const BODY_MAX = 8000;
const LANG_MAX = 40;
const SEND_WINDOW_MS = 10_000; // per user: a burst of 30 messages, then one message per 333 ms
const SEND_MAX = 30;
// Who may see channel c for ?: a DM participant who still shares a project with the other participant (a self-note
// needs none); project members of public channels, or private-channel members. Six placeholders, all the user.
const ACCESS = `((c.kind = 'dm' AND EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = ?)
    AND (NOT EXISTS (SELECT 1 FROM channel_members o WHERE o.channel_id = c.id AND o.user_id != ?)
      OR EXISTS (SELECT 1 FROM channel_members o JOIN members a ON a.user_id = ? JOIN members b ON b.user_id = o.user_id AND b.project_id = a.project_id
        WHERE o.channel_id = c.id AND o.user_id != ?)))
  OR (c.kind = 'channel' AND EXISTS (SELECT 1 FROM members pm WHERE pm.project_id = c.project_id AND pm.user_id = ?)
      AND (c.is_private = 0 OR EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = ?))))`;
const access = (userId) => Array(6).fill(userId);
const JOINED = 'EXISTS (SELECT 1 FROM channel_members jm WHERE jm.channel_id = c.id AND jm.user_id = ?)';
const MSG = `SELECT m.*,
  (SELECT COUNT(*) FROM messages r WHERE r.parent_id = m.id AND r.deleted = 0) AS reply_count,
  (SELECT MAX(r.created_at) FROM messages r WHERE r.parent_id = m.id AND r.deleted = 0) AS last_reply_at
  FROM messages m`;
const WORD = '[\\p{L}\\p{N}_]';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const checkName = (v) => {
  if (typeof v !== 'string' || !SLUG.test(v)) throw new HttpError(400, 'name must be a lowercase slug: a-z, 0-9, _ or -, 1-80 characters');
  return v;
};
const checkText = (v, field, max) => {
  if (typeof v !== 'string' || v.length > max) throw new HttpError(400, `${field} must be a string of at most ${max} characters`);
  return v;
};
const checkBody = (v) => {
  const body = str(v, 'body', { max: BODY_MAX });
  if (!body.trim()) throw new HttpError(400, 'body must not be blank');
  return body;
};

export function createChatStore(db) {
  const sends = createLimiter({ windowMs: SEND_WINDOW_MS, max: SEND_MAX });
  // Store tests migrate core + chat only, so the personal column may be absent. Full apps always have it.
  const hasPersonal = db.prepare(`PRAGMA table_info(projects)`).all().some((c) => c.name === 'personal');
  const refusePersonal = (projectId) => {
    if (hasPersonal && db.prepare('SELECT personal FROM projects WHERE id = ?').get(projectId)?.personal) {
      throw new HttpError(403, PERSONAL_CHAT);
    }
  };
  // Statements on the post and mention paths are prepared once: a post must cost the same in a 5- and a 50-member project.
  const stmt = {
    channelRow: db.prepare('SELECT * FROM channels WHERE id = ?'),
    messageRow: db.prepare(`${MSG} WHERE m.id = ?`),
    canAccess: db.prepare(`SELECT 1 FROM channels c WHERE c.id = ? AND ${ACCESS}`),
    insertMessage: db.prepare('INSERT INTO messages (id, channel_id, parent_id, user_id, body, kind, lang, created_at, mentions, client_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    updateMessage: db.prepare('UPDATE messages SET body = ?, mentions = ?, edited_at = ? WHERE id = ?'),
    publicPeople: db.prepare('SELECT u.id, u.name FROM members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ?'),
    privatePeople: db.prepare('SELECT u.id, u.name FROM channel_members cm JOIN members pm ON pm.user_id = cm.user_id AND pm.project_id = ? JOIN users u ON u.id = cm.user_id WHERE cm.channel_id = ?'),
    dmPeople: db.prepare('SELECT u.id, u.name FROM channel_members cm JOIN users u ON u.id = cm.user_id WHERE cm.channel_id = ?'),
  };
  const channelRow = (id) => stmt.channelRow.get(id);
  const messageRow = (id) => stmt.messageRow.get(id);
  const canAccess = (channelId, userId) => !!stmt.canAccess.get(channelId, ...access(userId));
  const requireChannel = (channelId, userId) => {
    if (!canAccess(channelId, userId)) throw new HttpError(404, 'Channel not found');
    return channelRow(channelId);
  };
  const visibleMessage = (id, userId) => {
    const m = messageRow(id);
    if (!m || !canAccess(m.channel_id, userId)) throw new HttpError(404, 'Message not found');
    return m;
  };

  // Unread counts messages by others, newer than the reader's last read mark; deleted messages never count.
  const selectChannels = (where, params, userId) => db.prepare(`
    SELECT c.*,
      (SELECT MAX(m.created_at) FROM messages m WHERE m.channel_id = c.id) AS last_message_at,
      (SELECT COUNT(*) FROM messages m WHERE m.channel_id = c.id AND m.user_id != ? AND m.deleted = 0
        AND m.created_at > COALESCE((SELECT r.last_read_at FROM reads r WHERE r.channel_id = c.id AND r.user_id = ?), 0)) AS unread
    FROM channels c WHERE ${where} ORDER BY c.created_at, c.rowid`).all(userId, userId, ...params).map((r) => toChannel(r, userId));
  const channelView = (id, userId) => selectChannels('c.id = ?', [id], userId)[0];

  function toChannel(r, userId) {
    const memberIds = db.prepare('SELECT user_id FROM channel_members WHERE channel_id = ? ORDER BY joined_at, user_id').all(r.id).map((m) => m.user_id);
    let name = r.is_private && r.kind === 'channel' ? r.name.slice(r.id.length + 1) : r.name;
    if (r.kind === 'dm') { // a DM has no name of its own: show the other participant (your own name for a self-DM)
      const other = memberIds.find((id) => id !== userId) ?? userId;
      name = db.prepare('SELECT name FROM users WHERE id = ?').get(other).name;
    }
    return {
      id: r.id, projectId: r.project_id, kind: r.kind, name, topic: r.topic, isPrivate: r.is_private === 1,
      createdBy: r.created_by, createdAt: r.created_at, memberIds, unread: r.unread, lastMessageAt: r.last_message_at,
    };
  }

  function toMessage(r) {
    return {
      id: r.id, channelId: r.channel_id, parentId: r.parent_id, userId: r.user_id, body: r.body, kind: r.kind, lang: r.lang,
      createdAt: r.created_at, editedAt: r.edited_at, deleted: r.deleted === 1, replyCount: r.reply_count, lastReplyAt: r.last_reply_at,
      mentions: JSON.parse(r.mentions),
    };
  }

  // @Name matches a member's first or full name, case-insensitively, on word boundaries. Only people who can see the
  // channel are candidates, so a mention never stores or exposes an id that cannot read the message. One regex covers
  // every candidate, and text without '@' does no work at all.
  const mentionsIn = (channel, body) => {
    if (!body.includes('@')) return [];
    const people = channel.kind === 'dm' ? stmt.dmPeople.all(channel.id).filter((u) => canAccess(channel.id, u.id))
      : channel.is_private ? stmt.privatePeople.all(channel.project_id, channel.id)
        : stmt.publicPeople.all(channel.project_id); // public: every project member can see it
    const idsByName = new Map(); // lowercase name -> user ids
    for (const u of people) {
      const full = u.name.trim();
      for (const n of new Set([full, full.split(/\s+/)[0]])) {
        if (!n) continue;
        const key = n.toLowerCase();
        idsByName.set(key, [...(idsByName.get(key) ?? []), u.id]);
      }
    }
    if (!idsByName.size) return [];
    const alternatives = [...idsByName.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
    const found = new Set();
    for (const m of body.matchAll(new RegExp(`(?<!${WORD})@(${alternatives})(?!${WORD})`, 'giu'))) {
      for (const id of idsByName.get(m[1].toLowerCase()) ?? []) found.add(id);
    }
    return [...found];
  };

  function insertChannel({ projectId, kind, name, topic, isPrivate, createdBy, members }) {
    const id = newId('ch_');
    const now = Date.now();
    tx(db, () => {
      db.prepare('INSERT INTO channels (id, project_id, kind, name, topic, is_private, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, projectId, kind, isPrivate && kind === 'channel' ? id + '/' + name : name, topic, isPrivate ? 1 : 0, createdBy, now);
      for (const u of members) db.prepare('INSERT INTO channel_members (channel_id, user_id, joined_at) VALUES (?, ?, ?)').run(id, u, now);
    });
    return id;
  }

  const createChannel = ({ projectId, name, topic = '', isPrivate = false, createdBy, memberIds = [] }) => {
    requireRole(db, projectId, createdBy, 'Editor');
    refusePersonal(projectId);
    checkName(name);
    checkText(topic, 'topic', TOPIC_MAX);
    if (!isPrivate && db.prepare('SELECT 1 FROM channels WHERE project_id = ? AND name = ?').get(projectId, name)) throw new HttpError(400, `#${name} is not available`);
    let members = [createdBy];
    if (isPrivate) {
      if (!Array.isArray(memberIds) || memberIds.some((u) => typeof u !== 'string' || !roleIn(db, projectId, u))) throw new HttpError(400, 'memberIds must be members of this project');
      members = [...new Set([createdBy, ...memberIds])];
    }
    const id = insertChannel({ projectId, kind: 'channel', name, topic, isPrivate: !!isPrivate, createdBy, members });
    return channelView(id, createdBy);
  };

  const updateChannel = (id, userId, { name, topic } = {}) => {
    const c = requireChannel(id, userId);
    if (c.kind === 'dm') throw new HttpError(400, 'DMs cannot be edited');
    if (c.created_by !== userId && rank(roleIn(db, c.project_id, userId)) < rank('Admin')) throw new HttpError(403, 'Only the creator or a project Admin can edit a channel');
    const nextName = name === undefined ? c.name : (c.is_private ? id + '/' : '') + checkName(name);
    const nextTopic = topic === undefined ? c.topic : checkText(topic, 'topic', TOPIC_MAX);
    if (nextName !== c.name && db.prepare('SELECT 1 FROM channels WHERE project_id = ? AND name = ?').get(c.project_id, nextName)) throw new HttpError(400, `#${nextName} is not available`);
    db.prepare('UPDATE channels SET name = ?, topic = ? WHERE id = ?').run(nextName, nextTopic, id);
    return channelView(id, userId);
  };

  // Creates #general for a project that has no channels yet, and joins the user to it.
  const ensureGeneral = (projectId, userId) => {
    if (db.prepare('SELECT COUNT(*) AS n FROM channels WHERE project_id = ?').get(projectId).n === 0) {
      const owner = db.prepare('SELECT owner_id FROM projects WHERE id = ?').get(projectId).owner_id;
      insertChannel({ projectId, kind: 'channel', name: GENERAL, topic: '', isPrivate: false, createdBy: owner, members: [owner] });
    }
    db.prepare(`INSERT OR IGNORE INTO channel_members (channel_id, user_id, joined_at)
      SELECT id, ?, ? FROM channels WHERE project_id = ? AND kind = 'channel' AND is_private = 0 AND name = ?`).run(userId, Date.now(), projectId, GENERAL);
  };

  // The channels the user has joined (private channels they are in, public ones they joined).
  const listChannels = (projectId, userId) => {
    requireRole(db, projectId, userId, 'Viewer');
    refusePersonal(projectId);
    ensureGeneral(projectId, userId);
    return selectChannels(`${ACCESS} AND c.kind = 'channel' AND c.project_id = ? AND ${JOINED}`, [...access(userId), projectId, userId], userId);
  };

  // Public channels in the project the user has not joined. Private channels never appear here.
  const browseChannels = (projectId, userId) => {
    requireRole(db, projectId, userId, 'Viewer');
    refusePersonal(projectId);
    ensureGeneral(projectId, userId);
    return selectChannels(`${ACCESS} AND c.kind = 'channel' AND c.project_id = ? AND c.is_private = 0 AND NOT ${JOINED}`, [...access(userId), projectId, userId], userId)
      .map(({ unread, ...channel }) => channel);
  };

  const getChannel = (id, userId) => {
    requireChannel(id, userId);
    return channelView(id, userId);
  };

  // Any project member can read a public channel; joining adds it to their list and to the member count.
  const join = (channelId, userId) => {
    const c = requireChannel(channelId, userId);
    if (c.kind === 'dm') throw new HttpError(400, 'DMs cannot be joined');
    if (c.is_private) throw new HttpError(403, 'Private channels are joined by invitation only');
    db.prepare('INSERT OR IGNORE INTO channel_members (channel_id, user_id, joined_at) VALUES (?, ?, ?)').run(channelId, userId, Date.now());
    return channelView(channelId, userId);
  };

  // Members of a private channel and joined public channels may leave. #general stays joined.
  const leave = (channelId, userId) => {
    const c = requireChannel(channelId, userId);
    if (c.kind === 'dm') throw new HttpError(400, 'DMs cannot be left');
    if (!c.is_private && c.name === GENERAL) throw new HttpError(400, `#${GENERAL} cannot be left`);
    db.prepare('DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?').run(channelId, userId);
    return channelView(channelId, userId);
  };

  // actorId must be able to see the private channel; userId is the project member being added.
  // Only the creator or a project Admin widens a private channel: any member could otherwise pull in people the creator kept out.
  const addMember = (channelId, userId, actorId) => {
    const c = requireChannel(channelId, actorId);
    if (c.kind !== 'channel' || !c.is_private) throw new HttpError(400, 'Only private channels have explicit members');
    if (c.created_by !== actorId && rank(roleIn(db, c.project_id, actorId)) < rank('Admin')) throw new HttpError(403, 'Only the creator or a project Admin can add people to a private channel');
    if (typeof userId !== 'string' || !roleIn(db, c.project_id, userId)) throw new HttpError(400, 'User is not a member of this project');
    db.prepare('INSERT OR IGNORE INTO channel_members (channel_id, user_id, joined_at) VALUES (?, ?, ?)').run(channelId, userId, Date.now());
    return channelView(channelId, actorId);
  };

  // Same rule as addMember: the creator or a project Admin, and the actor must be in the channel. Removal ends access at once.
  const removeMember = (channelId, userId, actorId) => {
    const c = requireChannel(channelId, actorId);
    if (c.kind !== 'channel' || !c.is_private) throw new HttpError(400, 'Only private channels have explicit members');
    if (c.created_by !== actorId && rank(roleIn(db, c.project_id, actorId)) < rank('Admin')) throw new HttpError(403, 'Only the creator or a project Admin can remove people from a private channel');
    if (typeof userId !== 'string' || !db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(channelId, userId)) throw new HttpError(400, 'User is not a member of this channel');
    db.prepare('DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?').run(channelId, userId);
    return channelView(channelId, actorId);
  };

  // Idempotent. Self-DMs (notes) need no shared project; any other pair must share one.
  const openDm = (userA, userB) => {
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(userB)) throw new HttpError(404, 'User not found');
    const self = userA === userB;
    if (!self && !db.prepare('SELECT 1 FROM members a JOIN members b ON b.project_id = a.project_id WHERE a.user_id = ? AND b.user_id = ?').get(userA, userB)) {
      throw new HttpError(403, 'You can only message people who share a project with you');
    }
    const existing = db.prepare(`SELECT c.id FROM channels c WHERE c.kind = 'dm'
      AND (SELECT COUNT(*) FROM channel_members m WHERE m.channel_id = c.id) = ?
      AND EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = c.id AND m.user_id = ?)
      AND EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = c.id AND m.user_id = ?)`).get(self ? 1 : 2, userA, userB);
    if (existing) return channelView(existing.id, userA);
    const id = insertChannel({ projectId: null, kind: 'dm', name: '', topic: '', isPrivate: true, createdBy: userA, members: [...new Set([userA, userB])] });
    return channelView(id, userA);
  };

  const listDms = (userId) => selectChannels(`${ACCESS} AND c.kind = 'dm'`, access(userId), userId)
    .sort((a, b) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt));

  const addMessage = ({ channelId, userId, body, kind = 'text', lang, parentId = null, clientId = null }) => {
    if (!sends.take(userId)) throw new HttpError(429, 'You are sending messages too fast. Wait a few seconds.');
    const channel = requireChannel(channelId, userId);
    const text = checkBody(body);
    if (kind !== 'text' && kind !== 'code') throw new HttpError(400, 'kind must be text or code');
    const language = kind === 'code' ? (str(lang, 'lang', { max: LANG_MAX, optional: true }) ?? null) : null;
    if (parentId !== null) {
      const parent = typeof parentId === 'string' ? db.prepare('SELECT channel_id, parent_id, deleted FROM messages WHERE id = ?').get(parentId) : null;
      if (parent?.channel_id !== channelId) throw new HttpError(400, 'parentId must be a message in this channel');
      if (parent.parent_id !== null) throw new HttpError(400, 'Replies to replies are not allowed');
      if (parent.deleted === 1) throw new HttpError(400, 'Cannot reply to a deleted message');
    }
    const id = newId('m_');
    stmt.insertMessage.run(id, channelId, parentId, userId, text, kind, language, Date.now(), JSON.stringify(mentionsIn(channel, text)), clientId);
    return toMessage(messageRow(id));
  };

  const editMessage = (id, userId, body) => {
    const m = visibleMessage(id, userId);
    if (m.user_id !== userId) throw new HttpError(403, 'Only the author can edit a message');
    if (m.deleted === 1) throw new HttpError(400, 'Deleted messages cannot be edited');
    const text = checkBody(body);
    stmt.updateMessage.run(text, JSON.stringify(mentionsIn(channelRow(m.channel_id), text)), Date.now(), id);
    return toMessage(messageRow(id));
  };

  // Soft delete: the row stays so thread replies keep their parent. Authors and project Admins may delete.
  const deleteMessage = (id, userId) => {
    const m = visibleMessage(id, userId);
    const channel = channelRow(m.channel_id);
    const admin = channel.project_id !== null && rank(roleIn(db, channel.project_id, userId)) >= rank('Admin');
    if (m.user_id !== userId && !admin) throw new HttpError(403, 'Only the author or a project Admin can delete a message');
    if (m.deleted === 0) db.prepare("UPDATE messages SET body = '', mentions = '[]', deleted = 1 WHERE id = ?").run(id);
    return toMessage(messageRow(id));
  };

  // Newest-first page of top-level messages, returned oldest-first. `before` is the id of the oldest message already shown.
  const listMessages = (channelId, userId, { before, limit = 50 } = {}) => {
    requireChannel(channelId, userId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, 'limit must be an integer from 1 to 100');
    let cursor = [];
    let cursorSql = '';
    if (before) {
      const b = db.prepare('SELECT created_at, rowid AS rid FROM messages WHERE id = ? AND channel_id = ?').get(before, channelId);
      if (!b) throw new HttpError(400, 'before must be a message in this channel');
      cursor = [b.created_at, b.rid];
      cursorSql = 'AND (m.created_at, m.rowid) < (?, ?)';
    }
    const rows = db.prepare(`${MSG} WHERE m.channel_id = ? AND m.parent_id IS NULL ${cursorSql} ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`)
      .all(channelId, ...cursor, limit);
    return rows.reverse().map(toMessage);
  };

  const listThread = (parentId, userId) => {
    const parent = visibleMessage(parentId, userId);
    if (parent.parent_id !== null) throw new HttpError(400, 'Only top-level messages have threads');
    return db.prepare(`${MSG} WHERE m.parent_id = ? ORDER BY m.created_at, m.rowid`).all(parentId).map(toMessage);
  };

  const getMessage = (id, userId) => toMessage(visibleMessage(id, userId));

  // `at` is capped at server time so a skewed client clock cannot hide future messages.
  const markRead = (channelId, userId, at = Date.now()) => {
    requireChannel(channelId, userId);
    if (!Number.isInteger(at) || at < 0) throw new HttpError(400, 'at must be a timestamp in ms');
    db.prepare(`INSERT INTO reads (channel_id, user_id, last_read_at) VALUES (?, ?, ?)
      ON CONFLICT (channel_id, user_id) DO UPDATE SET last_read_at = MAX(last_read_at, excluded.last_read_at)`)
      .run(channelId, userId, Math.min(at, Date.now()));
    return { channelId, lastReadAt: db.prepare('SELECT last_read_at FROM reads WHERE channel_id = ? AND user_id = ?').get(channelId, userId).last_read_at };
  };

  const unreadCounts = (userId) => Object.fromEntries(selectChannels(ACCESS, access(userId), userId).map((c) => [c.id, c.unread]));

  return {
    createChannel, updateChannel, listChannels, browseChannels, getChannel, canAccess, canPost: canAccess,
    join, leave, addMember, removeMember, openDm, listDms,
    addMessage, editMessage, deleteMessage, listMessages, listThread, getMessage,
    markRead, unreadCounts,
  };
}
