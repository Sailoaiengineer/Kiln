// Load-test clients. Per user: one /ws JSON socket (subscribed to the load channel) and the project and scene Yjs
// documents with awareness, all over real WebSockets through connectY from test/yclient.js.
import WebSocket from 'ws';
import { connectY } from '../yclient.js';

export const FILE = 'load-typing.txt';
export const CHANNEL_NAME = 'load';
const READY_MS = 15_000;

// Bytes and frames received by every harness socket: what the server sent to clients.
export const meter = { bytes: 0, frames: 0 };
const countFrames = (ws) => ws.on('message', (data) => { meter.bytes += data.length; meter.frames += 1; });

const timeout = (p, ms, label) => {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms: ${label}`)), ms); });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
};

// JSON /ws client: requests resolve with the reply that carries the same id; every message also goes to onEvent listeners.
function openHub(port, token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
  const listeners = new Set();
  const waiters = new Map();
  let seq = 0;
  countFrames(ws);
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString('utf8'));
    const waiter = msg.id === undefined ? undefined : waiters.get(msg.id);
    if (waiter) { waiters.delete(msg.id); waiter(msg); }
    for (const fn of listeners) fn(msg);
  });
  const opened = new Promise((resolve, reject) => { ws.once('open', resolve); ws.on('error', reject); });
  return {
    ws, opened,
    onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    request(msg) {
      const id = `r${++seq}`;
      const reply = new Promise((resolve) => waiters.set(id, resolve));
      ws.send(JSON.stringify({ ...msg, id }));
      return reply;
    },
    close() { ws.close(); },
  };
}

// Starts all sockets for one user at once; `ready` resolves when /ws is subscribed and both Yjs docs have synced.
export function openUser(port, projectId, channelId, pool) {
  const { user, token } = pool;
  const hub = openHub(port, token);
  const project = connectY(port, token, `project:${projectId}`);
  const scene = connectY(port, token, `scene:${projectId}`);
  countFrames(project.ws); countFrames(scene.ws);
  project.awareness.setLocalState({ user: { id: user.id, name: user.name, color: '#F97316' } });
  const subscribed = timeout(hub.opened, READY_MS, 'ws open')
    .then(() => hub.request({ t: 'chat.subscribe', channelIds: [channelId] }))
    .then((reply) => { if (!reply.subscribed?.includes(channelId)) throw new Error(`chat subscribe refused: ${JSON.stringify(reply)}`); });
  const ready = Promise.all([
    timeout(subscribed, READY_MS, 'chat subscribe'),
    timeout(project.synced, READY_MS, 'project doc sync'),
    timeout(scene.synced, READY_MS, 'scene doc sync'),
  ]);
  return {
    user, role: pool.role, token, hub, project, scene, ready,
    close() { project.close(); scene.close(); hub.close(); },
  };
}

// The join storm: every socket is opened in the same tick. Returns the clients and each one's time to ready (ms).
export async function connectAll(port, projectId, channelId, pool) {
  const t0 = performance.now();
  const clients = pool.map((p) => openUser(port, projectId, channelId, p));
  try {
    const syncMs = await Promise.all(clients.map((c) => c.ready.then(() => performance.now() - t0)));
    return { clients, syncMs };
  } catch (e) {
    closeAll(clients);
    throw e;
  }
}

export function closeAll(clients) {
  for (const c of clients) c.close();
}
