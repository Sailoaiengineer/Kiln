// Chat REST API under /api/chat. The store decides every permission (404 no access, 403 not allowed);
// each mutation then emits through events.js so REST and WebSocket clients see the same pushes.
import { HttpError, str } from '../../lib/http.js';
import { createChatEvents } from './events.js';

// str() rejects '', but topics may be empty.
const text = (v, field, max) => {
  if (typeof v !== 'string' || v.length > max) throw new HttpError(400, `${field} must be a string of at most ${max} characters`);
  return v;
};
const bool = (v, field) => {
  if (v !== undefined && typeof v !== 'boolean') throw new HttpError(400, `${field} must be a boolean`);
  return v ?? false;
};
const int = (v, field) => {
  if (!Number.isInteger(v)) throw new HttpError(400, `${field} must be an integer`);
  return v;
};
const ids = (v, field) => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x.length > 100)) throw new HttpError(400, `${field} must be an array of ids`);
  return v;
};
const id = (v, field) => str(v, field, { max: 100 });
const MESSAGE_MAX = 8000;

export function registerRoutes(ctx, store) {
  const { router } = ctx;
  const events = createChatEvents(ctx, store);

  router.get('/api/chat/projects/:projectId/channels', ({ params, user }) => store.listChannels(params.projectId, user.id));

  // Public channels in the project that the user has not joined (no private ones).
  router.get('/api/chat/projects/:projectId/channels/browse', ({ params, user }) => store.browseChannels(params.projectId, user.id));

  router.post('/api/chat/projects/:projectId/channels', ({ params, body, user }) => {
    const channel = store.createChannel({
      projectId: params.projectId, createdBy: user.id,
      name: str(body.name, 'name', { max: 80 }),
      topic: text(body.topic ?? '', 'topic', 250),
      isPrivate: bool(body.isPrivate, 'isPrivate'),
      memberIds: ids(body.memberIds ?? [], 'memberIds'),
    });
    events.channelChanged(channel);
    return channel;
  });

  router.patch('/api/chat/channels/:id', ({ params, body, user }) => {
    const channel = store.updateChannel(params.id, user.id, {
      name: body.name === undefined ? undefined : str(body.name, 'name', { max: 80 }),
      topic: body.topic === undefined ? undefined : text(body.topic, 'topic', 250),
    });
    events.channelChanged(channel);
    return channel;
  });

  router.post('/api/chat/channels/:id/join', ({ params, user }) => {
    const channel = store.join(params.id, user.id);
    events.channelChanged(channel);
    return channel;
  });

  router.post('/api/chat/channels/:id/leave', ({ params, user }) => {
    const channel = store.leave(params.id, user.id);
    events.unsubscribeUser(channel.id, user.id);
    events.channelChanged(channel, user.id);
    return channel;
  });

  router.post('/api/chat/channels/:id/members', ({ params, body, user }) => {
    const channel = store.addMember(params.id, id(body.userId, 'userId'), user.id);
    events.channelChanged(channel);
    return channel;
  });

  // The removed member loses the channel's live pushes now, and is told the channel changed (their sidebar drops it).
  router.delete('/api/chat/channels/:id/members/:userId', ({ params, user }) => {
    const channel = store.removeMember(params.id, id(params.userId, 'userId'), user.id);
    events.unsubscribeUser(channel.id, params.userId);
    events.channelChanged(channel, params.userId);
    return channel;
  });

  router.get('/api/chat/channels/:id/messages', ({ params, query, user }) => store.listMessages(params.id, user.id, {
    before: query.before || undefined,
    limit: query.limit === undefined ? undefined : int(Number(query.limit), 'limit'),
  }));

  router.post('/api/chat/channels/:id/messages', ({ params, body, user }) => {
    const message = store.addMessage({
      channelId: params.id, userId: user.id,
      body: str(body.body, 'body', { max: MESSAGE_MAX }),
      kind: str(body.kind ?? 'text', 'kind', { max: 10 }),
      lang: str(body.lang, 'lang', { max: 40, optional: true }),
      parentId: str(body.parentId, 'parentId', { max: 100, optional: true }),
    });
    events.messageCreated(message);
    return message;
  });

  router.patch('/api/chat/messages/:id', ({ params, body, user }) => {
    const message = store.editMessage(params.id, user.id, str(body.body, 'body', { max: MESSAGE_MAX }));
    events.messageEdited(message);
    return message;
  });

  router.delete('/api/chat/messages/:id', ({ params, user }) => {
    const message = store.deleteMessage(params.id, user.id);
    events.messageDeleted(message, user.id);
    return message;
  });

  router.get('/api/chat/messages/:id/thread', ({ params, user }) => ({
    parent: store.getMessage(params.id, user.id),
    replies: store.listThread(params.id, user.id),
  }));

  router.post('/api/chat/channels/:id/read', ({ params, body, user }) => {
    const read = store.markRead(params.id, user.id, body.at === undefined ? undefined : int(body.at, 'at'));
    events.read(params.id, user.id, read.lastReadAt);
    return read;
  });

  router.get('/api/chat/dms', ({ user }) => store.listDms(user.id));

  router.post('/api/chat/dms', ({ body, user }) => {
    const channel = store.openDm(user.id, id(body.userId, 'userId'));
    events.channelChanged(channel);
    return channel;
  });

  router.get('/api/chat/unread', ({ user }) => store.unreadCounts(user.id));
}
