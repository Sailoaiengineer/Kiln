// One JSON WebSocket (/ws) shared by chat, run, presence. Reconnects with backoff and replays subscriptions.
import { wsUrl } from './api.js';

const listeners = new Map(); // type -> Set<fn>
const pending = new Map(); // id -> {resolve, reject, timer}
const onOpen = new Set(); // fns re-run after every (re)connect, e.g. re-subscribe
let ws, seq = 0, backoff = 500, wanted = false, queue = [], retry = null;
const MAX_QUEUE = 500; // frames kept while offline; the oldest go first (requests among them then time out)

export const connected = () => ws?.readyState === 1;

export function connect() {
  wanted = true;
  clearTimeout(retry); retry = null;
  if (ws && ws.readyState <= 1) return;
  const sock = ws = new WebSocket(wsUrl('/ws'));
  ws.onopen = () => { backoff = 500; emit('rt.open', {}); for (const fn of onOpen) fn(); for (const m of queue.splice(0)) ws.send(m); };
  ws.onmessage = (e) => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.id && pending.has(m.id) && (m.t.endsWith('.ok') || m.t.endsWith('.error') || m.t === 'error')) {
      const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.timer);
      m.t.endsWith('.ok') ? p.resolve(m) : p.reject(Object.assign(new Error(m.error), { status: m.status }));
      return;
    }
    emit(m.t, m);
  };
  ws.onclose = () => {
    if (ws !== sock) return; // a socket replaced after disconnect(): its late close must not fail the new one's requests
    closed();
    if (wanted) retry = setTimeout(() => { retry = null; if (wanted) connect(); }, backoff = Math.min(backoff * 2, 10000));
  };
}

// Also cancels a pending reconnect (it used to reconnect after sign-out) and drops frames queued for this session.
export function disconnect() {
  wanted = false; clearTimeout(retry); retry = null; queue = [];
  const old = ws; ws = null;
  if (old) { old.onopen = old.onmessage = old.onclose = null; old.close(); closed(); }
}

function closed() {
  emit('rt.close', {});
  for (const [id, p] of pending) { clearTimeout(p.timer); p.reject(new Error('Disconnected')); pending.delete(id); }
}

function emit(t, m) {
  for (const fn of listeners.get(t) ?? []) fn(m);
  for (const fn of listeners.get('*') ?? []) fn(m);
}

// on('chat.message', fn) -> unsubscribe fn
export function on(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); return () => listeners.get(t).delete(fn); }
export function onReconnect(fn) { onOpen.add(fn); if (connected()) fn(); return () => onOpen.delete(fn); }

const enqueue = (d) => { queue.push(d); if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE); };
export function send(msg) { const d = JSON.stringify(msg); connected() ? ws.send(d) : enqueue(d); }

// request({ t: 'chat.send', ... }) -> Promise of the '.ok' reply; rejects on '.error' or after 15 s.
// A timed-out frame still waiting in the offline queue is dropped, so it is not sent later behind a Retry.
export function request(msg, ms = 15000) {
  const id = String(++seq);
  const frame = JSON.stringify({ ...msg, id });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); queue = queue.filter((d) => d !== frame); reject(new Error('Timed out')); }, ms);
    pending.set(id, { resolve, reject, timer });
    connected() ? ws.send(frame) : enqueue(frame);
  });
}
