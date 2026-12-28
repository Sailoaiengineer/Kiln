// Kiln's own server, running inside the page. Same modules, router and hub as server/app.js; requests and sockets
// arrive from fetch/WebSocket stand-ins (bridge.js) instead of node:http. Run and GitHub need a real machine and are left out.
import './shims/globals.js';
import { EventEmitter } from 'events';
import { Buffer } from 'buffer';
import { loadConfig } from '../server/lib/config.js';
import { openDb, migrate } from '../server/lib/db.js';
import { coreMigrations } from '../server/lib/core-schema.js';
import { createRouter, HttpError } from '../server/lib/http.js';
import { createHub } from '../server/lib/ws.js';
import { createMailer } from '../server/lib/mailer.js';
import { userForToken } from '../server/lib/access.js';
import { ServerSocket } from './shims/ws.js';
import auth from '../server/modules/auth/index.js';
import projects from '../server/modules/projects/index.js';
import sync from '../server/modules/sync/index.js';
import history from '../server/modules/history/index.js';
import ai from '../server/modules/ai/index.js';
import chat from '../server/modules/chat/index.js';
import scene from '../server/modules/scene/index.js';
import extensions from '../server/modules/extensions/index.js';

const modules = [auth, projects, sync, history, ai, chat, scene, extensions];

export async function createBrowserApp({ secretKey, fetch, onWrite, log = (l, ...a) => console[l === 'error' ? 'error' : 'log']('[kiln]', ...a) }) {
  const config = loadConfig({
    dbPath: ':memory:', dataDir: '/data', publicUrl: location.origin, secretKey,
    ollamaUrl: 'http://claude.local', ollamaModels: 'claude', // the built-in Claude source (see claude-ai.js)
    mail: { transport: 'console', from: 'Kiln <no-reply@localhost>', resendApiKey: '' },
  });
  const db = openDb(config.dbPath);
  migrate(db, coreMigrations);
  const router = createRouter();
  const hub = createHub({ log });
  const upgrades = [];
  const ctx = { config, db, router, hub, log, fetch, services: {}, onUpgrade: (prefix, fn) => upgrades.push({ prefix, fn }) };
  ctx.services.mailer = createMailer(config, log);
  // Registered first, so they answer before the modules' own routes: projects live only in this browser, and there is no run module.
  router.post('/api/projects/:id/invites', () => { throw new HttpError(400, 'This edition keeps projects in your browser only, so invite links cannot work. Use the Kiln desktop app or a Kiln server to work together.'); });
  router.get('/api/run/languages', () => []);
  for (const m of modules) migrate(db, m.migrations ?? []);
  for (const m of modules) await m.init?.(ctx);
  router.get('/api/health', () => ({ ok: true, version: '0.4.0', app: true }), { public: true });
  const tokenOf = (req) => {
    const h = req.headers.authorization;
    if (h?.startsWith('Bearer ')) return h.slice(7);
    try { return new URL(req.url, 'http://x').searchParams.get('token'); } catch { return null; }
  };
  const authOf = (req) => userForToken(db, tokenOf(req));
  ctx.auth = authOf;

  // One HTTP request -> Response. Streaming handlers (AI chat) get a ReadableStream body that fills as they write.
  async function request(method, url, headers, body, signal) {
    const req = new EventEmitter();
    Object.assign(req, { method, url, headers, socket: { remoteAddress: '127.0.0.1' } });
    const buf = body == null ? Buffer.alloc(0) : Buffer.from(body);
    const origOn = req.on.bind(req);
    req.on = (ev, fn) => { origOn(ev, fn); if (ev === 'end') queueMicrotask(() => { if (buf.length) req.emit('data', buf); req.emit('end'); }); return req; };

    const res = new EventEmitter();
    let status = 200, ctrl; const hdrs = {};
    let ready; const headersReady = new Promise((r) => (ready = r));
    const stream = new ReadableStream({ start: (c) => (ctrl = c) });
    const enc = (c) => (typeof c === 'string' ? new TextEncoder().encode(c) : new Uint8Array(c));
    Object.assign(res, {
      headersSent: false, writableEnded: false, destroyed: false,
      setHeader: (k, v) => { hdrs[k.toLowerCase()] = String(v); },
      getHeader: (k) => hdrs[k.toLowerCase()],
      writeHead(s, h = {}) { status = s; for (const [k, v] of Object.entries(h)) hdrs[k.toLowerCase()] = String(v); res.headersSent = true; return res; },
      flushHeaders() { res.headersSent = true; ready(); },
      write(c) { res.headersSent = true; ready(); if (c != null && !res.destroyed) ctrl.enqueue(enc(c)); return true; },
      end(c) { if (res.writableEnded) return; if (c != null && !res.destroyed) ctrl.enqueue(enc(c)); res.writableEnded = res.headersSent = true; ready(); try { ctrl.close(); } catch { /* cancelled */ } res.emit('finish'); res.emit('close'); },
    });
    signal?.addEventListener('abort', () => { if (!res.writableEnded) { res.destroyed = true; res.emit('close'); try { ctrl.error(new DOMException('Aborted', 'AbortError')); } catch { /* done */ } } });
    const done = router.handle(req, res, ctx, authOf).then((handled) => {
      if (!handled && !res.writableEnded) { status = 404; res.end(JSON.stringify({ error: 'Not found' })); }
      if (method !== 'GET') onWrite?.();
    }, (e) => { log('error', e); if (!res.writableEnded) { status = 500; res.end(JSON.stringify({ error: 'Internal error' })); } });
    await Promise.race([headersReady, done]);
    const nobody = status === 204 || status === 304;
    return new Response(nobody ? null : stream, { status, headers: hdrs });
  }

  // A browser-side WebSocket stand-in connected to the server's /ws hub or /yjs sync.
  function connect(url, client) {
    const u = new URL(url, location.href);
    const req = { url: u.pathname + u.search, headers: {} };
    const server = new ServerSocket();
    server.peer = client;
    client._server = server;
    const user = authOf(req);
    if (!user) return setTimeout(() => client._closed(4401, 'Unauthorized'), 0);
    const socket = { serverSide: server, destroy: () => server.terminate() };
    server.on('message', () => onWrite?.());
    setTimeout(() => {
      const up = upgrades.find((x) => u.pathname.startsWith(x.prefix));
      if (u.pathname === '/ws') hub.attach(server, user);
      else if (up) up.fn(req, socket, null, user, u);
      else return server.close(4404, 'Not found');
      client._opened(); // after the server listens, so the client's first frames are heard
    }, 0);
  }
  return { ctx, db, request, connect };
}
