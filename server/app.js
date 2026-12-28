// App factory: wires config, DB, router, WS hub and modules. index.js starts it; tests call createApp().
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname, resolve, sep } from 'node:path';
import { mkdirSync } from 'node:fs';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { loadConfig } from './lib/config.js';
import { openDb, migrate } from './lib/db.js';
import { coreMigrations } from './lib/core-schema.js';
import { createRouter, send } from './lib/http.js';
import { createHub } from './lib/ws.js';
import { createMailer } from './lib/mailer.js';
import { userForToken, sha256 } from './lib/access.js';
import { modules } from './modules/index.js';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary' };

const COMPRESS = new Set(['.html', '.js', '.css', '.json', '.svg', '.ttf', '.wasm']);
const gzipAsync = promisify(gzip);

export async function createApp(overrides = {}) {
  const config = loadConfig(overrides);
  mkdirSync(config.dataDir, { recursive: true });
  const log = overrides.log ?? ((level, ...a) => console[level === 'error' ? 'error' : 'log'](`[${level}]`, ...a));
  const db = openDb(config.dbPath);
  migrate(db, coreMigrations);
  const router = createRouter();
  const hub = createHub({ log, ...(config.realtime ?? {}) });
  const upgrades = []; // [{ prefix, fn(req, socket, head, user, url) }]
  const ctx = {
    config, db, router, hub, log,
    services: {}, // cross-module APIs, e.g. ctx.services.sync.getProjectFiles(projectId)
    onUpgrade: (prefix, fn) => upgrades.push({ prefix, fn }),
  };
  ctx.services.mailer = createMailer(config, log); // before modules init, so auth can send mail
  for (const m of modules) migrate(db, m.migrations ?? []);
  for (const m of modules) await m.init?.(ctx);

  // Bearer header for HTTP; ?token= for WebSockets and iframe previews (browsers can't set headers there).
  const tokenOf = (req) => {
    const h = req.headers.authorization;
    if (h?.startsWith('Bearer ')) return h.slice(7);
    try { return new URL(req.url, 'http://x').searchParams.get('token'); } catch { return null; }
  };
  const auth = (req) => userForToken(db, tokenOf(req));
  ctx.auth = auth;

  // Live sockets (/ws and /yjs alike) whose session may be revoked. Every ~5 s a socket whose session is gone is destroyed,
  // so logout or a password change ends them. Hub and sync code never see revocation, so it is enforced here.
  const liveSockets = new Set(); // { socket, tokenHash }
  const sessionAlive = db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?');
  const sweep = setInterval(() => {
    for (const c of liveSockets) if (!sessionAlive.get(c.tokenHash, Date.now())) c.socket.destroy();
  }, overrides.sessionSweepMs ?? 5000);
  sweep.unref();
  const pruneSessions = () => { try { db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now()); } catch (e) { log('error', e); } };
  pruneSessions();
  const prune = setInterval(pruneSessions, 3600_000);
  prune.unref();

  // Desktop only (oauthHandoff): the server is on this computer, so a web page whose name was re-pointed at 127.0.0.1 could
  // otherwise use it and run programs. Such a page still sends its own name in Host.
  const badHost = (req) => config.oauthHandoff && !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '');

  // Built files, kept in memory with their gzip copy: they are few, and every visitor downloads the same ones.
  const assets = new Map(); // file -> { mtimeMs, ready: Promise<{ body, zipped }> }
  const assetOf = (file, mtimeMs) => {
    const hit = assets.get(file);
    if (hit?.mtimeMs === mtimeMs) return hit.ready;
    const ready = readFile(file).then(async (body) => ({ body, zipped: COMPRESS.has(extname(file)) && body.length > 1024 ? await gzipAsync(body) : null }));
    assets.set(file, { mtimeMs, ready });
    ready.catch(() => assets.delete(file));
    return ready;
  };

  const distDir = resolve(overrides.distDir ?? join(import.meta.dirname, '..', 'dist'));
  const server = http.createServer(async (req, res) => {
    if (badHost(req)) return send(res, 403, { error: 'Unknown host' });
    if (await router.handle(req, res, ctx, auth)) return;
    if (req.url.startsWith('/api/') || req.url.startsWith('/preview/')) return send(res, 404, { error: 'Not found' });
    // Static SPA (production build). Dev uses Vite's proxy instead.
    try {
      let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
      let file = resolve(distDir, p || 'index.html');
      if (file !== distDir && !file.startsWith(distDir + sep)) return send(res, 400, { error: 'Bad path' });
      let info = await stat(file).catch(() => null);
      if (!info?.isFile()) {
        // An old tab asking for a chunk a deploy replaced needs a 404, not the page's HTML.
        if (file.startsWith(join(distDir, 'assets') + sep)) return send(res, 404, { error: 'Not found' });
        file = join(distDir, 'index.html');
        info = await stat(file);
      }
      const hashed = file.startsWith(join(distDir, 'assets') + sep); // Vite puts a content hash in these names
      const etag = `"${info.size}-${info.mtimeMs}"`;
      const caching = { 'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache', etag, vary: 'accept-encoding' };
      const framing = extname(file) === '.html' ? { 'content-security-policy': "frame-ancestors 'self'", 'x-frame-options': 'SAMEORIGIN' } : {};
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ...caching, ...framing }); return res.end(); }
      const { body, zipped } = await assetOf(file, info.mtimeMs);
      const useZip = zipped && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'content-length': (useZip ? zipped : body).length, ...(useZip ? { 'content-encoding': 'gzip' } : {}), ...caching, ...framing });
      res.end(useZip ? zipped : body);
    } catch { send(res, 404, { error: 'Not found' }); }
  });

  server.on('upgrade', (req, socket, head) => {
    let url;
    if (badHost(req)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy(); }
    try { url = new URL(req.url, 'http://x'); }
    catch { socket.write('HTTP/1.1 400 Bad Request\r\n\r\n'); return socket.destroy(); }
    const user = auth(req);
    if (!user) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
    const conn = { socket, tokenHash: sha256(tokenOf(req) ?? '') };
    liveSockets.add(conn);
    socket.on('close', () => liveSockets.delete(conn));
    if (url.pathname === '/ws') return hub.wss.handleUpgrade(req, socket, head, (ws) => hub.attach(ws, user));
    const u = upgrades.find((x) => url.pathname.startsWith(x.prefix));
    if (u) return u.fn(req, socket, head, user, url);
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy();
  });

  router.get('/api/health', () => ({ ok: true, version: '0.4.0' }), { public: true });

  return {
    ctx, server,
    listen: (port = config.port, host = config.host) => new Promise((r) => {
      if (config.sandbox === 'process' && !['127.0.0.1', '::1', 'localhost'].includes(host)) log('warn', `sandbox: the 'process' driver has no isolation and the server listens on ${host}. Use KILN_SANDBOX=docker for anything others can reach.`);
      server.listen(port, host, () => r(server.address().port));
    }),
    close: async () => {
      clearInterval(sweep); clearInterval(prune);
      for (const m of modules) await m.close?.(ctx);
      for (const c of hub.clients) c.ws.terminate();
      hub.close?.();
      const closed = new Promise((r) => server.close(r));
      server.closeAllConnections?.();
      await closed;
      db.close();
    },
  };
}
