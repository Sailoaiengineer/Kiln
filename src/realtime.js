// One JSON WebSocket (/ws) shared by chat, run, presence. Reconnects with backoff and replays subscriptions.
import { get, wsUrl } from './api.js';

const listeners = new Map(); // type -> Set<fn>
const pending = new Map(); // id -> {resolve, reject, timer}
const onOpen = new Set(); // fns re-run after every (re)connect, e.g. re-subscribe
const STABLE_MS = 5000; // a socket that lived this long resets the backoff; one closed right after opening does not
let retry = null;
let ws, seq = 0, backoff = 500, wanted = false, queue = [];

export const connected = () => ws?.readyState === 1;

export function connect() {
  wanted = true;
  clearTimeout(retry);
  if (ws && ws.readyState <= 1) return;
  ws = new WebSocket(wsUrl('/ws'));
  let openedAt = Infinity;
  ws.onopen = () => { openedAt = Date.now(); emit('rt.open', {}); for (const fn of onOpen) fn(); for (const m of queue.splice(0)) ws.send(m); };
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
    emit('rt.close', {});
    for (const [id, p] of pending) { clearTimeout(p.timer); p.reject(new Error('Disconnected')); pending.delete(id); }
    if (!wanted) return;
    // A refused upgrade looks like any other drop. If the session was revoked, this request gets 401 and api() signs out.
    if (openedAt === Infinity) get('/api/auth/me').catch(() => {});
    else if (Date.now() - openedAt > STABLE_MS) backoff = 500;
    backoff = Math.min(backoff * 2, 10000);
    retry = setTimeout(connect, backoff * (0.5 + Math.random() / 2)); // spread out, so a server restart is not met by every client at once
  };
}

export function disconnect() { wanted = false; clearTimeout(retry); ws?.close(); }

function emit(t, m) {
  for (const fn of listeners.get(t) ?? []) fn(m);
  for (const fn of listeners.get('*') ?? []) fn(m);
}

// on('chat.message', fn) -> unsubscribe fn
export function on(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); return () => listeners.get(t).delete(fn); }
export function onReconnect(fn) { onOpen.add(fn); if (connected()) fn(); return () => onOpen.delete(fn); }

export function send(msg) { const d = JSON.stringify(msg); connected() ? ws.send(d) : queue.push(d); }

// request({ t: 'chat.send', ... }) -> Promise of the '.ok' reply; rejects on '.error' or after 15 s.
// A timed-out frame still waiting in the offline queue is dropped, so it is not sent later behind a Retry.
export function request(msg, ms = 15000) {
  const id = String(++seq);
  const frame = JSON.stringify({ ...msg, id });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); queue = queue.filter((d) => d !== frame); reject(new Error('Timed out')); }, ms);
    pending.set(id, { resolve, reject, timer });
    connected() ? ws.send(frame) : queue.push(frame);
  });
}
