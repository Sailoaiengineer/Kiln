// JSON event hub on /ws. Client messages: { t: 'chat.send', id?, ...payload }.
// Modules register handlers by type prefix; replies/broadcasts are { t, ... } objects.
// Binary Yjs sync is NOT here: it lives on /yjs/<doc> (modules/sync).
import { WebSocketServer } from 'ws';

export function createHub({ log } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
  const handlers = new Map(); // prefix -> fn(client, msg)
  const clients = new Set();
  const topics = new Map(); // topic -> Set<client>
  const closeHooks = [];

  const hub = {
    wss, clients,
    // on('chat.', async (client, msg) => {...}) — return value (if any) is sent back as { t: msg.t + '.ok', id: msg.id, ...value }
    on(prefix, fn) { handlers.set(prefix, fn); },
    onClose(fn) { closeHooks.push(fn); },
    subscribe(client, topic) { if (!topics.has(topic)) topics.set(topic, new Set()); topics.get(topic).add(client); client.topics.add(topic); },
    unsubscribe(client, topic) { topics.get(topic)?.delete(client); client.topics.delete(topic); },
    // Topics: 'project:<id>', 'user:<id>', 'channel:<id>', 'run:<id>' — modules choose; access is checked at subscribe time.
    publish(topic, msg, except) { const data = JSON.stringify(msg); for (const c of topics.get(topic) ?? []) if (c !== except) c.sendRaw(data); },
    toUser(userId, msg) { hub.publish('user:' + userId, msg); },
    attach(ws, user) {
      const client = {
        ws, user, topics: new Set(), state: {},
        send: (msg) => client.sendRaw(JSON.stringify(msg)),
        sendRaw: (data) => { if (ws.readyState === 1) ws.send(data); },
      };
      clients.add(client);
      hub.subscribe(client, 'user:' + user.id);
      ws.on('message', async (raw, isBinary) => {
        if (isBinary) return;
        let msg;
        try { msg = JSON.parse(raw.toString('utf8')); } catch { return client.send({ t: 'error', error: 'Invalid JSON' }); }
        if (!msg || typeof msg.t !== 'string') return client.send({ t: 'error', error: 'Missing t' });
        const entry = [...handlers].find(([p]) => msg.t.startsWith(p));
        if (!entry) return client.send({ t: 'error', id: msg.id, error: `Unknown type ${msg.t}` });
        try {
          const out = await entry[1](client, msg);
          if (out !== undefined) client.send({ t: msg.t + '.ok', id: msg.id, ...out });
        } catch (e) {
          if (!e.status) log?.('error', e);
          client.send({ t: msg.t + '.error', id: msg.id, error: e.status ? e.message : 'Internal error', status: e.status ?? 500 });
        }
      });
      ws.on('close', () => {
        clients.delete(client);
        for (const t of client.topics) topics.get(t)?.delete(client);
        for (const fn of closeHooks) { try { fn(client); } catch (e) { log?.('error', e); } }
      });
      return client;
    },
  };
  return hub;
}
