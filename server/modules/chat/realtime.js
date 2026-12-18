// WebSocket side of chat: channel subscriptions, send/edit/delete, read marks and typing.
// Writes go through the store (which checks access) and then events (which publish), so WS and REST behave the same.
import { HttpError, str } from '../../lib/http.js';
import { createChatEvents } from './events.js';

const MAX_CHANNEL_IDS = 200;
const TYPING_GAP_MS = 2000;
const idStr = (v, field, optional = false) => str(v, field, { max: 100, optional });
const channelIdList = (v) => {
  if (!Array.isArray(v) || v.length > MAX_CHANNEL_IDS) throw new HttpError(400, `channelIds must be an array of at most ${MAX_CHANNEL_IDS} ids`);
  return v.map((c) => idStr(c, 'channelIds'));
};

export function registerRealtime(ctx, store) {
  const { hub, db } = ctx;
  const events = createChatEvents(ctx, store);
  const topic = (channelId) => `channel:${channelId}`;
  const typedAt = new Map(); // `${userId}|${channelId}` -> time of the last typing broadcast

  const handlers = {
    'chat.subscribe': (client, msg) => {
      const subscribed = []; const denied = [];
      for (const channelId of channelIdList(msg.channelIds)) {
        if (store.canAccess(channelId, client.user.id)) { hub.subscribe(client, topic(channelId)); subscribed.push(channelId); }
        else denied.push(channelId);
      }
      return { subscribed, denied };
    },
    'chat.unsubscribe': (client, msg) => {
      const channelIds = channelIdList(msg.channelIds);
      for (const channelId of channelIds) hub.unsubscribe(client, topic(channelId));
      return { unsubscribed: channelIds };
    },
    'chat.send': (client, msg) => {
      const clientId = idStr(msg.clientId, 'clientId', true);
      const channelId = idStr(msg.channelId, 'channelId');
      if (clientId) {
        const prior = db.prepare('SELECT id FROM messages WHERE user_id=? AND channel_id=? AND client_id=?').get(client.user.id, channelId, clientId);
        if (prior) return { message: store.getMessage(prior.id, client.user.id), clientId };
      }
      const message = store.addMessage({ clientId,
        channelId: idStr(msg.channelId, 'channelId'), userId: client.user.id, body: msg.body,
        kind: msg.kind, lang: msg.lang, parentId: idStr(msg.parentId, 'parentId', true) ?? null,
      });
      events.messageCreated(message);
      return { message, clientId };
    },
    'chat.edit': (client, msg) => {
      const message = store.editMessage(idStr(msg.messageId, 'messageId'), client.user.id, msg.body);
      events.messageEdited(message);
      return { message };
    },
    'chat.delete': (client, msg) => {
      const message = store.deleteMessage(idStr(msg.messageId, 'messageId'), client.user.id);
      events.messageDeleted(message, client.user.id);
      return { message };
    },
    'chat.read': (client, msg) => {
      const channelId = idStr(msg.channelId, 'channelId');
      const { lastReadAt } = store.markRead(channelId, client.user.id, msg.at);
      events.read(channelId, client.user.id, lastReadAt);
      return { unread: store.unreadCounts(client.user.id) };
    },
    // Not stored and not acknowledged: typing is best-effort, so no reply is sent on success.
    'chat.typing': (client, msg) => {
      const channelId = idStr(msg.channelId, 'channelId');
      const parentId = idStr(msg.parentId, 'parentId', true) ?? null;
      const userId = client.user.id;
      if (!store.canAccess(channelId, userId)) throw new HttpError(404, 'Channel not found');
      const key = `${userId}|${channelId}`;
      const now = Date.now();
      const last = typedAt.get(key);
      if (last !== undefined && now - last < TYPING_GAP_MS) return;
      typedAt.set(key, now);
      hub.publish(topic(channelId), { t: 'chat.typing', channelId, parentId, userId }, client);
    },
  };

  hub.on('chat.', (client, msg) => {
    const handler = handlers[msg.t];
    if (!handler) throw new HttpError(400, `Unknown chat event ${msg.t}`);
    return handler(client, msg);
  });

  // Drop a user's throttle entries once their last connection closes.
  hub.onClose((client) => {
    if ([...hub.clients].some((c) => c.user.id === client.user.id)) return;
    for (const key of typedAt.keys()) if (key.startsWith(`${client.user.id}|`)) typedAt.delete(key);
  });

  // Called when a user leaves a project: their open sockets stop receiving its channels. The store refuses their sends.
  // Private-channel memberships go too, so a user added back to the project does not regain those channels.
  ctx.services.chatRealtime = {
    revoke(userId, projectId) {
      db.prepare(`DELETE FROM channel_members WHERE user_id = ? AND channel_id IN
        (SELECT id FROM channels WHERE project_id = ? AND kind = 'channel' AND is_private = 1)`).run(userId, projectId);
      for (const { id } of db.prepare('SELECT id FROM channels WHERE project_id = ?').all(projectId)) events.unsubscribeUser(id, userId);
      // DMs need a shared project: stop the live pushes of every DM the user can no longer read.
      for (const { id } of db.prepare(`SELECT c.id FROM channels c JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = ? WHERE c.kind = 'dm'`).all(userId)) {
        if (!store.canAccess(id, userId)) events.unsubscribeUser(id, userId);
      }
    },
  };
}
