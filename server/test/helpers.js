// Shared test helpers: boot an in-memory app on a random port and talk to it over HTTP/WS.
import { createApp } from '../app.js';
import { mkdtempSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createSession, newId } from '../lib/access.js';

export async function boot(overrides = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'kiln-'));
  chmodSync(dataDir, 0o755); // mkdtemp makes 0700; the sandbox's unprivileged uid must traverse it
  const app = await createApp({ dbPath: ':memory:', dataDir, log: () => {}, ...overrides });
  const port = await app.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const api = async (method, path, body, token) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
  return { app, ctx: app.ctx, port, base, api, close: () => app.close() };
}

// Insert a user directly and return { user, token } (bypasses signup so non-auth tests stay independent).
export function makeUser(db, name = 'Test User') {
  const id = newId('u_');
  const email = `${id}@test.dev`;
  db.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?,?,?,?)').run(id, email, name, Date.now());
  return { user: { id, email, name }, token: createSession(db, id) };
}

export function makeProject(db, ownerId, name = 'demo') {
  const id = newId('p_');
  db.prepare('INSERT INTO projects (id, name, owner_id, created_at) VALUES (?,?,?,?)').run(id, name, ownerId, Date.now());
  db.prepare('INSERT INTO members (project_id, user_id, role, added_at) VALUES (?,?,?,?)').run(id, ownerId, 'Owner', Date.now());
  return id;
}

export function addMember(db, projectId, userId, role) {
  db.prepare('INSERT INTO members (project_id, user_id, role, added_at) VALUES (?,?,?,?)').run(projectId, userId, role, Date.now());
}

// JSON WebSocket client with a promise-based next(type) helper.
export function wsClient(port, token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
  const queue = []; const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    const i = waiters.findIndex((w) => w.pred(m));
    if (i >= 0) waiters.splice(i, 1)[0].resolve(m); else queue.push(m);
  });
  const next = (pred, ms = 3000) => {
    const p = typeof pred === 'string' ? (m) => m.t === pred : pred;
    const i = queue.findIndex(p);
    if (i >= 0) return Promise.resolve(queue.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const w = { pred: p, resolve };
      waiters.push(w);
      setTimeout(() => { const j = waiters.indexOf(w); if (j >= 0) { waiters.splice(j, 1); reject(new Error('timeout waiting for ' + (typeof pred === 'string' ? pred : 'predicate'))); } }, ms);
    });
  };
  let seq = 0;
  const request = (msg) => { const id = String(++seq); ws.send(JSON.stringify({ ...msg, id })); return next((m) => m.id === id); };
  return { ws, next, request, send: (m) => ws.send(JSON.stringify(m)), opened: new Promise((r, j) => { ws.on('open', r); ws.on('error', j); }), close: () => ws.close() };
}
