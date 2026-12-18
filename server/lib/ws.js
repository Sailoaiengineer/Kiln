// JSON event hub on /ws. Client messages: { t: 'chat.send', id?, ...payload }.
// Modules register handlers by type prefix; replies/broadcasts are { t, ... } objects.
// Binary Yjs sync is NOT here: it lives on /yjs/<doc> (modules/sync), which reuses the helpers below.
import { WebSocket, WebSocketServer } from 'ws';
import { createLimiter } from './ratelimit.js';

export const WS_LIMITS = {
  maxPayload: 1024 * 1024, // inbound frame; larger closes with 1009 (chat bodies are capped at 8000 chars)
  maxBuffered: 4 * 1024 * 1024, // queued outbound bytes for one client; above this the client is too slow and is terminated
  pingMs: 30_000, // heartbeat period; a socket that missed a pong since the previous ping is terminated
  rate: { windowMs: 10_000, max: 200 }, // inbound messages per connection; over the limit closes with 1008
  maxPerUser: 20, // open /ws sockets per user; the extra one closes with 1008
};

// Liveness for any socket: ping every pingMs, terminate a socket that has not ponged since the last ping.
export function createHeartbeat({ pingMs = WS_LIMITS.pingMs } = {}) {
  const socks = new Set();
  const timer = setInterval(() => {
    for (const ws of socks) {
      if (!ws.isAlive) { socks.delete(ws); ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, pingMs);
  timer.unref?.();
  return {
    track(ws) {
      ws.isAlive = true;
      ws.on('pong', () => { ws.isAlive = true; });
      socks.add(ws);
      ws.once('close', () => socks.delete(ws));
    },
    close() { clearInterval(timer); socks.clear(); },
  };
}

// Sends unless the client's queue is already over maxBuffered: then the client cannot keep up, so it is terminated.
export function sendBounded(ws, data, maxBuffered = WS_LIMITS.maxBuffered) {
  if (ws.readyState !== WebSocket.OPEN) return false;
  if (ws.bufferedAmount > maxBuffered) { ws.terminate(); return false; }
  ws.send(data);
  return true;
}

export function createHub({ log, ...opts } = {}) {
  const lim = { ...WS_LIMITS, ...opts };
  const wss = new WebSocketServer({ noServer: true, maxPayload: lim.maxPayload });
  const handlers = new Map(); // prefix -> fn(client, msg)
  const clients = new Set();
  const topics = new Map(); // topic -> Set<client>
  const closeHooks = [];
  const perUser = new Map(); // user id -> open sockets
  const rate = createLimiter(lim.rate); // keyed by connection id
  const heartbeat = createHeartbeat({ pingMs: lim.pingMs });
  let seq = 0;

  const hub = {
    wss, clients,
    // on('chat.', async (client, msg) => {...}) — return value (if any) is sent back as { t: msg.t + '.ok', id: msg.id, ...value }
    on(prefix, fn) { handlers.set(prefix, fn); },
    onClose(fn) { closeHooks.push(fn); },
    subscribe(client, topic) { if (!topics.has(topic)) topics.set(topic, new Set()); topics.get(topic).add(client); client.topics.add(topic); },
    unsubscribe(client, topic) {
      const set = topics.get(topic);
      if (set) { set.delete(client); if (!set.size) topics.delete(topic); }
      client.topics.delete(topic);
    },
    // Topics: 'project:<id>', 'user:<id>', 'channel:<id>', 'run:<id>' — modules choose; access is checked at subscribe time.
    // The message is serialized once here; each client gets the same string.
    publish(topic, msg, except) {
      const data = JSON.stringify(msg);
      for (const c of topics.get(topic) ?? []) if (c !== except) c.sendRaw(data);
    },
    toUser(userId, msg) { hub.publish('user:' + userId, msg); },
    attach(ws, user) {
      ws.on('error', (e) => log?.('warn', 'ws socket', e.message));
      const open = perUser.get(user.id) ?? 0;
      if (open >= lim.maxPerUser) { ws.close(1008, 'Too many connections'); return null; }
      perUser.set(user.id, open + 1);
      const client = {
        ws, user, topics: new Set(), state: {}, id: ++seq,
        send: (msg) => client.sendRaw(JSON.stringify(msg)),
        sendRaw: (data) => { sendBounded(ws, data, lim.maxBuffered); },
      };
      clients.add(client);
      heartbeat.track(ws);
      hub.subscribe(client, 'user:' + user.id);
      ws.on('message', async (raw, isBinary) => {
        if (!rate.take(client.id)) return ws.close(1008, 'Rate limit exceeded');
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
        rate.reset(client.id);
        const left = perUser.get(user.id) - 1;
        if (left > 0) perUser.set(user.id, left); else perUser.delete(user.id);
        for (const t of client.topics) hub.unsubscribe(client, t);
        for (const fn of closeHooks) { try { fn(client); } catch (e) { log?.('error', e); } }
      });
      return client;
    },
    close() { heartbeat.close(); rate.close(); },
  };
  return hub;
}
