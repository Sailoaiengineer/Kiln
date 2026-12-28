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
  // One query per sweep for all sessions in use: a lookup per socket stalled the server for tens of ms at 10,000 sockets.
  const liveSockets = new Map(); // tokenHash -> Set<socket>
  const sessionsAlive = db.prepare('SELECT token_hash FROM sessions WHERE expires_at > ? AND token_hash IN (SELECT value FROM json_each(?))');
  const sweep = setInterval(() => {
    if (!liveSockets.size) return;
    const alive = new Set(sessionsAlive.all(Date.now(), JSON.stringify([...liveSockets.keys()])).map((r) => r.token_hash));
    for (const [hash, socks] of liveSockets) if (!alive.has(hash)) for (const s of socks) s.destroy();
  }, overrides.sessionSweepMs ?? 5000);
  sweep.unref();

  const zipped = new Map(); // file -> { mtimeMs, body: Promise<Buffer> }: each build file is compressed once
  const distDir = resolve(overrides.distDir ?? join(import.meta.dirname, '..', 'dist'));
  const server = http.createServer(async (req, res) => {
    if (await router.handle(req, res, ctx, auth)) return;
    if (req.url.startsWith('/api/') || req.url.startsWith('/preview/')) return send(res, 404, { error: 'Not found' });
    // Static SPA (production build). Dev uses Vite's proxy instead.
    try {
      let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
      let file = resolve(distDir, p || 'index.html');
      if (file !== distDir && !file.startsWith(distDir + sep)) return send(res, 400, { error: 'Bad path' });
      let info = await stat(file).catch(() => null);
      const hashed = file.startsWith(join(distDir, 'assets') + sep); // Vite puts a content hash in these names
      if (!info?.isFile()) {
        if (hashed) return send(res, 404, { error: 'Not found' }); // a tab from before a deploy must not get HTML as a script
        file = join(distDir, 'index.html');
        info = await stat(file);
      }
      const cache = { 'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache', vary: 'accept-encoding' };
      const zip = COMPRESS.has(extname(file)) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
      if (zip && zipped.get(file)?.mtimeMs !== info.mtimeMs) zipped.set(file, { mtimeMs: info.mtimeMs, body: readFile(file).then((b) => gzipAsync(b)).catch((e) => { zipped.delete(file); throw e; }) });
      const body = await (zip ? zipped.get(file).body : readFile(file));
      if (zip) cache['content-encoding'] = 'gzip';
      const framing = extname(file) === '.html' ? { 'content-security-policy': "frame-ancestors 'self'", 'x-frame-options': 'SAMEORIGIN' } : {};
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', ...cache, ...framing });
      res.end(body);
    } catch { send(res, 404, { error: 'Not found' }); }
  });

  server.on('upgrade', (req, socket, head) => {
    let url;
    try { url = new URL(req.url, 'http://x'); }
    catch { socket.write('HTTP/1.1 400 Bad Request\r\n\r\n'); return socket.destroy(); }
    const user = auth(req);
    if (!user) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
    const tokenHash = sha256(tokenOf(req) ?? '');
    if (!liveSockets.has(tokenHash)) liveSockets.set(tokenHash, new Set());
    liveSockets.get(tokenHash).add(socket);
    socket.on('close', () => { const set = liveSockets.get(tokenHash); set?.delete(socket); if (!set?.size) liveSockets.delete(tokenHash); });
    if (url.pathname === '/ws') return hub.wss.handleUpgrade(req, socket, head, (ws) => hub.attach(ws, user));
    const u = upgrades.find((x) => url.pathname.startsWith(x.prefix));
    if (u) return u.fn(req, socket, head, user, url);
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy();
  });

  router.get('/api/health', () => ({ ok: true, version: '0.5.0' }), { public: true });

  return {
    ctx, server,
    listen: (port = config.port, host = config.host) => new Promise((r) => {
      if (config.sandbox === 'process' && !['127.0.0.1', '::1', 'localhost'].includes(host)) log('warn', `sandbox: the 'process' driver has no isolation and the server listens on ${host}. Use KILN_SANDBOX=docker for anything others can reach.`);
      server.listen(port, host, () => r(server.address().port));
    }),
    close: async () => {
      clearInterval(sweep);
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
