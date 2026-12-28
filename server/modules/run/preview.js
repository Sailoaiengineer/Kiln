// Live preview: short-lived capability URLs (/preview/<capId>/) that serve a project's current files under a sandboxing CSP.
// Iframes cannot send Bearer headers, so the capability id is the credential; membership is re-checked on every request.
import { randomBytes } from 'node:crypto';
import { requireRole, roleIn, sha256 } from '../../lib/access.js';
import { HttpError } from '../../lib/http.js';
import { createLimiter } from '../../lib/ratelimit.js';

const TTL_MS = 60 * 60 * 1000;
const MINT_WINDOW_MS = 60 * 1000;
const MINT_MAX = 30; // per user: a preview is minted when the panel opens or its link lapses, never in a loop

// The sandbox directive gives every preview an opaque origin, so it can never read Kiln's localStorage token.
const CSP = "sandbox allow-scripts allow-forms allow-modals; default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src 'self'";
const SECURITY = { 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
const HTML = 'text/html; charset=utf-8';
const TEXT = 'text/plain; charset=utf-8';
const MIME = {
  html: HTML, htm: HTML, css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8', svg: 'image/svg+xml; charset=utf-8', wasm: 'application/wasm', txt: TEXT, md: TEXT,
};
const mimeFor = (path) => MIME[path.split('.').pop().toLowerCase()] ?? TEXT;

// Injected into every served HTML page. It forwards console output, uncaught errors and failed fetch/XHR calls to the
// Kiln preview console (src/run/preview.js), and evaluates console REPL input from the parent. No-op when opened top-level.
// Kept as a function so tests can run this exact source in a vm context.
export function previewHook() {
  if (parent === window) return;
  var cap = function (s) { return s.length > 2048 ? s.slice(0, 2048) + '...' : s; };
  var isObj = function (v) { return v !== null && typeof v === 'object' && !(v instanceof Error); };
  var str = function (v) {
    if (v instanceof Error) return v.stack || String(v);
    if (typeof v === 'string') return v;
    try { return JSON.stringify(v, null, 2) ?? String(v); } catch (e) { return String(v); }
  };
  var send = function (level, values, repl) {
    try {
      parent.postMessage({kilnPreview:true,level:level,json:level==='table'||values.some(isObj),repl:!!repl,args:values.map(function (v) { return cap(str(v)); })}, '*');
    } catch (e) {}
  };
  ['log', 'info', 'warn', 'error', 'debug', 'table'].forEach(function (m) {
    var o = console[m];
    console[m] = function () { if (o) o.apply(console, arguments); send(m, Array.prototype.slice.call(arguments)); };
  });
  addEventListener('error', function (e) { send('error', [e.error ?? e.message]); });
  addEventListener('unhandledrejection', function (e) { send('error', [e.reason]); });
  var urlOf = function (u) { return typeof u === 'string' ? u : (u && u.url) || String(u); };
  if (window.fetch) {
    var fetch0 = window.fetch;
    window.fetch = function (input) {
      var url = urlOf(input);
      return fetch0.apply(window, arguments).then(function (r) {
        if (!r.ok) send('error', ['fetch ' + url + ' failed: ' + r.status]);
        return r;
      }, function (err) {
        send('error', ['fetch ' + url + ' failed: ' + ((err && err.message) || 'network error')]);
        throw err;
      });
    };
  }
  if (window.XMLHttpRequest) {
    var open0 = XMLHttpRequest.prototype.open, send0 = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) { this.kilnReq = 'XHR ' + method + ' ' + urlOf(url); return open0.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
      var x = this;
      x.addEventListener('error', function () { send('error', [x.kilnReq + ' failed: network error']); });
      x.addEventListener('loadend', function () {
        if (x.status && (x.status < 200 || x.status >= 300)) send('error', [x.kilnReq + ' failed: ' + x.status]);
      });
      return send0.apply(this, arguments);
    };
  }
  // The frame is sandboxed without allow-same-origin, so its origin is opaque and eval here cannot reach Kiln's storage
  // or cookies. Only the parent window may send (checked here), and the code is the same user's own input.
  addEventListener('message', function (e) {
    if (e.source !== parent || !e.data || e.data.kilnPreviewEval !== true || typeof e.data.code !== 'string') return;
    var ok = true, value;
    try { value = (0, eval)(e.data.code); } catch (err) { ok = false; value = err; }
    send(ok ? 'result' : 'error', [value], true);
  });
}
// One line, so line numbers in the console match the project's file. Comment lines go first or they would swallow the rest.
const HOOK = `<script>(${String(previewHook).replace(/^\s*\/\/.*$/gm, '').replace(/\s*\n\s*/g, ' ')})()</script>`;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inject = (html) => {
  const m = /<head(\s[^>]*)?>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html); // after <head>; else after a doctype (keeps standards mode); else top
  const at = m ? m.index + m[0].length : 0;
  return html.slice(0, at) + HOOK + html.slice(at);
};

const PAGE_CSS = `:root{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0B1120;color:#E2E8F0;font:13px/20px Inter,ui-sans-serif,system-ui,sans-serif}main{max-width:440px;padding:24px;text-align:center}h1{margin:0 0 6px;font-size:15px;font-weight:600}p{margin:0;color:#94A3B8}code{font:12px/16px 'JetBrains Mono',ui-monospace,Menlo,monospace;color:#FB923C}ul{list-style:none;margin:16px 0 0;padding:0;display:grid;gap:6px}a{display:block;padding:8px 12px;border:1px solid #1E293B;border-radius:6px;background:#0F172A;color:#FB923C;text-decoration:none;font:12px/16px 'JetBrains Mono',ui-monospace,Menlo,monospace}a:hover{border-color:#334155;background:#16203A}`;
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${PAGE_CSS}</style></head><body><main>${body}</main></body></html>`;
const gone = () => page('Preview unavailable', '<h1>Preview unavailable</h1><p>This preview link has expired or you no longer have access. Reopen the preview from Kiln.</p>');
const listing = (files) => {
  const htmls = [...files.keys()].filter((f) => /\.html?$/i.test(f)).sort();
  const items = htmls.length
    ? `<ul>${htmls.map((f) => `<li><a href="${f.split('/').map(encodeURIComponent).join('/')}">${esc(f)}</a></li>`).join('')}</ul>`
    : '<p>This project has no HTML files yet.</p>';
  return page('Preview', `<h1>No index.html yet</h1><p>Create an index.html file to preview this project.</p>${items}`);
};

function reply(res, status, type, body) {
  res.writeHead(status, { ...SECURITY, 'content-type': type });
  res.end(body);
}

export function initPreview(ctx) {
  const caps = new Map(); // capId -> { projectId, userId, sessionHash, expiresAt }; per app instance
  const reads = createLimiter({ windowMs: 10000, max: 300 });
  const mints = createLimiter({ windowMs: MINT_WINDOW_MS, max: MINT_MAX });
  // The session behind a capability must still exist: logout and password changes revoke previews too.
  const sessionAlive = (hash) => !!ctx.db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?').get(hash, Date.now());
  ctx.router.post('/api/preview/:projectId', ({ req, params, user }) => {
    requireRole(ctx.db, params.projectId, user.id); // any member; 404 for non-members
    if (!mints.take(user.id)) throw new HttpError(429, 'Too many preview requests. Wait a minute.');
    const now = Date.now();
    for (const [id, c] of caps) if (c.expiresAt <= now) caps.delete(id);
    const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : new URL(req.url, 'http://x').searchParams.get('token');
    const capId = randomBytes(16).toString('base64url');
    caps.set(capId, { projectId: params.projectId, userId: user.id, sessionHash: sha256(bearer ?? ''), expiresAt: now + TTL_MS });
    return { url: `/preview/${capId}/` };
  });

  // Registered longest-first: the router takes the first match, and '/preview/<id>/' must not fall to the no-slash route.
  const serve = async ({ params, res }) => {
    const cap = caps.get(params.capId);
    if (!cap || cap.expiresAt <= Date.now()) { caps.delete(params.capId); return reply(res, 404, HTML, inject(gone())); }
    if (!reads.take(cap.userId)) return reply(res, 429, HTML, 'Preview rate limit exceeded');
    if (!roleIn(ctx.db, cap.projectId, cap.userId) || !sessionAlive(cap.sessionHash)) { caps.delete(params.capId); return reply(res, 404, HTML, inject(gone())); }
    if (params.path === undefined) { // '/preview/<id>' -> trailing slash so relative asset URLs resolve inside the capability
      res.writeHead(302, { ...SECURITY, location: `/preview/${encodeURIComponent(params.capId)}/` });
      return res.end();
    }
    const rel = params.path.replace(/\/+/g, '/').replace(/^\//, '');
    if (rel.split(/[\\/]/).includes('..')) return reply(res, 400, HTML, inject(page('Bad path', '<h1>Bad path</h1><p>Paths may not contain ".." segments.</p>')));
    try {
      const sync = ctx.services.sync;
      const files = sync.previewFiles ? await sync.previewFiles(cap.projectId) : await sync.getProjectFiles(cap.projectId);
      const name = rel === '' || rel.endsWith('/') ? rel + 'index.html' : rel;
      const body = files.get(name);
      if (body === undefined) {
        if (name === 'index.html') return reply(res, 200, HTML, inject(listing(files)));
        return reply(res, 404, HTML, inject(page('Not found', `<h1>Not found</h1><p><code>${esc('/' + name)}</code> is not in this project.</p>`)));
      }
      const type = mimeFor(name);
      return reply(res, 200, type, type === HTML ? inject(body) : body);
    } catch (e) {
      ctx.log('error', e);
      return reply(res, 500, HTML, inject(page('Preview failed', '<h1>Preview failed</h1><p>The project could not be loaded. Try again.</p>')));
    }
  };
  ctx.router.get('/preview/:capId/:path*', serve, { public: true });
  ctx.router.get('/preview/:capId', serve, { public: true });
}
