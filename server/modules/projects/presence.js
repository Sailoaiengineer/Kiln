// Presence: a socket that joined a project is online there. Sockets are the source of truth, so a user with two tabs counts once and a closed tab drops out by itself.
import { HttpError, str } from '../../lib/http.js';
import { requireRole } from '../../lib/access.js';

const topic = (projectId) => 'project:' + projectId;

export function setupPresence(ctx) {
  const { db, hub } = ctx;
  const onlineUsers = (projectId) => [...new Set([...hub.clients].filter((c) => c.state.presence?.has(projectId)).map((c) => c.user.id))];
  const broadcast = (projectId) => hub.publish(topic(projectId), { t: 'presence.update', projectId, online: onlineUsers(projectId) });
  const leave = (client, projectId) => {
    client.state.presence.delete(projectId);
    hub.unsubscribe(client, topic(projectId));
    broadcast(projectId);
  };
  // Removes a user's sockets (or every socket when userId is omitted) from a project's presence and topic.
  const drop = (projectId, userId) => {
    for (const c of hub.clients) if (c.state.presence?.has(projectId) && (!userId || c.user.id === userId)) leave(c, projectId);
  };

  hub.on('presence.', (client, msg) => {
    const projectId = str(msg.projectId, 'projectId', { max: 64 });
    if (msg.t === 'presence.join') {
      requireRole(db, projectId, client.user.id, 'Viewer');
      (client.state.presence ??= new Set()).add(projectId);
      hub.subscribe(client, topic(projectId));
      broadcast(projectId);
      return { projectId, online: onlineUsers(projectId) };
    }
    if (msg.t === 'presence.leave') {
      if (client.state.presence?.has(projectId)) leave(client, projectId);
      return { projectId };
    }
    throw new HttpError(400, `Unknown message ${msg.t}`);
  });
  hub.onClose((client) => { for (const p of client.state.presence ?? []) broadcast(p); });

  return { onlineUsers, drop };
}
