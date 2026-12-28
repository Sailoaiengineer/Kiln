// Minimal JSON router. Handlers: async ({ req, res, params, query, body, user, ctx }) => value.
// Return a value to send it as JSON (200), return undefined after writing res yourself, or throw HttpError.
import { createLimiter } from './ratelimit.js';

export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

const MAX_BODY = 1024 * 1024; // 1 MB JSON; raw uploads use opts.raw with their own limit
const MINUTE = 60_000;
const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SECURITY_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };

// The client address for rate limits. X-Forwarded-For is read only with config.trustProxy: the one trusted proxy appends the
// address it saw as the rightmost entry, and anything to its left was sent by the client.
let warnedProxy = false;
// IPv6 addresses count by their /64: one home or phone line usually gets a whole /64, so a full address would let one
// person spread over 2^64 keys and skip every per-IP limit. IPv4-mapped addresses count as the IPv4 address.
export function ipKey(ip) {
  const bare = String(ip).split('%')[0];
  if (!bare.includes(':')) return bare;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare);
  if (mapped) return mapped[1];
  const [head, tail] = bare.split('::');
  const h = head ? head.split(':') : []; const t = tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':') + '::/64';
}

export function clientIp(req, config) {
  const socketIp = req.socket?.remoteAddress ?? '';
  if (!config?.trustProxy) {
    if (!warnedProxy && process.env.NODE_ENV === 'production' && req.headers['x-forwarded-for']) {
      warnedProxy = true;
      console.warn('[warn] Requests arrive through a proxy but KILN_TRUST_PROXY is not 1: every visitor shares one sign-up and sign-in limit.');
    }
    return ipKey(socketIp);
  }
  const hops = String(req.headers['x-forwarded-for'] ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  return ipKey(hops.at(-1) ?? socketIp);
}

// Throws 429 with Retry-After (whole seconds) when key is over the limit; otherwise counts the request.
function takeOrThrow(res, limiter, key) {
  if (limiter.take(key)) return;
  const secs = Math.max(1, Math.ceil(limiter.retryAfter(key) / 1000));
  res.setHeader('retry-after', secs);
  throw new HttpError(429, `Too many requests. Try again in ${secs} seconds.`);
}

export function createRouter() {
  const routes = [];
  let limits = null; // global limiters, built on the first request from ctx.config
  const limitsOf = (config) => (limits ??= {
    ip: createLimiter({ windowMs: MINUTE, max: config.rateLimit.ipPerMin }), // requests without a valid session
    user: createLimiter({ windowMs: MINUTE, max: config.rateLimit.userPerMin }), // requests with a valid session
    writes: createLimiter({ windowMs: MINUTE, max: config.rateLimit.writesPerMin }),
  });
  // opts.limit: { windowMs, max, key: 'ip' | 'user' } adds a per-route limiter. A number is the body size limit for that route.
  // opts.check({ params, user }) runs before the body is read, so a request it throws for never buffers its body.
  const add = (method) => (path, handler, opts = {}) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/\/:(\w+)(\*)?/g, (_, k, star) => { keys.push(k); return star ? '/(.*)' : '/([^/]+)'; }) + '/?$');
    const rate = opts.limit && typeof opts.limit === 'object' ? { limiter: createLimiter(opts.limit), key: opts.limit.key ?? 'ip' } : null;
    routes.push({ method, re, keys, handler, opts, rate });
  };
  const router = { get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE'), routes };

  // auth(req) -> user|null is supplied by the app. opts.public skips the 401.
  router.handle = async (req, res, ctx, auth) => {
    let url;
    try { url = new URL(req.url, 'http://x'); }
    catch { send(res, 400, { error: 'Malformed URL' }); return true; } // e.g. "GET //[" made new URL throw outside any try and killed the process
    const isApi = url.pathname.startsWith('/api/');
    if (isApi) for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    let match;
    const route = routes.find((r) => r.method === req.method && (match = r.re.exec(url.pathname)));
    if (!route && !isApi) return false;
    try {
      const user = auth(req);
      // Signed-in requests share a per-user budget, so many people behind one NAT do not throttle each other.
      if (isApi) {
        const lim = limitsOf(ctx.config);
        if (user) takeOrThrow(res, lim.user, user.id);
        else takeOrThrow(res, lim.ip, clientIp(req, ctx.config));
      }
      if (!route) return false;
      let params;
      try { params = Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(match[i + 1])])); }
      catch { throw new HttpError(400, 'Malformed URL'); }
      if (!user && !route.opts.public) throw new HttpError(401, 'Sign in required');
      if (user && WRITE.has(req.method)) takeOrThrow(res, limitsOf(ctx.config).writes, user.id);
      if (route.rate) takeOrThrow(res, route.rate.limiter, route.rate.key === 'user' && user ? user.id : clientIp(req, ctx.config));
      if (route.opts.check) route.opts.check({ params, user }); // throws before the body is read (e.g. a 20 MB upload by a non-member)
      const limit = typeof route.opts.limit === 'number' ? route.opts.limit : MAX_BODY;
      const body = route.opts.raw ? await readRaw(req, limit) : await readJson(req, limit);
      const out = await route.handler({ req, res, params, query: Object.fromEntries(url.searchParams), body, user, ctx });
      if (out !== undefined && !res.writableEnded) send(res, 200, out);
    } catch (e) {
      const status = e.status ?? 500;
      if (status === 500) ctx.log?.('error', e);
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'Internal error' : e.message, ...(e.extra ?? {}) });
      else res.end();
    }
    return true;
  };
  return router;
}

export function send(res, status, data) {
  const json = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(json);
}

function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0, over = false;
    // On overflow keep draining (discarding) so the client still receives the 413 instead of a reset.
    req.on('data', (c) => { size += c.length; if (over) return; if (size > limit) { over = true; chunks.length = 0; reject(new HttpError(413, 'Body too large')); } else chunks.push(c); });
    req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
    req.on('error', () => reject(new HttpError(400, 'Request aborted'))); // the client left: not a server error
  });
}

const isJson = (type) => /^application\/json(\s*;|$)/i.test(String(type ?? '').trim());

async function readJson(req, limit) {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  const buf = await readRaw(req, limit);
  if (!buf.length) return {};
  if (!isJson(req.headers['content-type'])) throw new HttpError(415, 'Content-Type must be application/json');
  try {
    // Keys named __proto__ are dropped while parsing, so no later merge can change an object's prototype.
    const v = JSON.parse(buf.toString('utf8'), (k, val) => (k === '__proto__' ? undefined : val));
    return v && typeof v === 'object' ? v : {};
  } catch { throw new HttpError(400, 'Invalid JSON'); }
}

// Validation helper for trust boundaries: str(body.name, 'name', { max: 80 })
export function str(v, field, { min = 1, max = 10000, optional = false } = {}) {
  if (v === undefined || v === null || v === '') { if (optional) return undefined; throw new HttpError(400, `${field} is required`); }
  if (typeof v !== 'string') throw new HttpError(400, `${field} must be a string`);
  if (v.length < min || v.length > max) throw new HttpError(400, `${field} must be ${min}-${max} characters`);
  return v;
}
