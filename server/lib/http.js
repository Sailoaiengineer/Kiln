// Minimal JSON router. Handlers: async ({ req, res, params, query, body, user, ctx }) => value.
// Return a value to send it as JSON (200), return undefined after writing res yourself, or throw HttpError.
export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

const MAX_BODY = 1024 * 1024; // 1 MB JSON; raw uploads use opts.raw with their own limit

export function createRouter() {
  const routes = [];
  const add = (method) => (path, handler, opts = {}) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/\/:(\w+)(\*)?/g, (_, k, star) => { keys.push(k); return star ? '/(.*)' : '/([^/]+)'; }) + '/?$');
    routes.push({ method, re, keys, handler, opts });
  };
  const router = { get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE'), routes };

  // auth(req) -> user|null is supplied by the app. opts.public skips the 401.
  router.handle = async (req, res, ctx, auth) => {
    const url = new URL(req.url, 'http://x');
    let match;
    const route = routes.find((r) => r.method === req.method && (match = r.re.exec(url.pathname)));
    if (!route) return false;
    try {
      let params;
      try { params = Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(match[i + 1])])); }
      catch { throw new HttpError(400, 'Malformed URL'); }
      const user = auth(req);
      if (!user && !route.opts.public) throw new HttpError(401, 'Sign in required');
      const body = route.opts.raw ? await readRaw(req, route.opts.limit ?? MAX_BODY) : await readJson(req);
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
    req.on('error', reject);
  });
}

async function readJson(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  const buf = await readRaw(req, MAX_BODY);
  if (!buf.length) return {};
  try { const v = JSON.parse(buf.toString('utf8')); return v && typeof v === 'object' ? v : {}; }
  catch { throw new HttpError(400, 'Invalid JSON'); }
}

// Validation helper for trust boundaries: str(body.name, 'name', { max: 80 })
export function str(v, field, { min = 1, max = 10000, optional = false } = {}) {
  if (v === undefined || v === null || v === '') { if (optional) return undefined; throw new HttpError(400, `${field} is required`); }
  if (typeof v !== 'string') throw new HttpError(400, `${field} must be a string`);
  if (v.length < min || v.length > max) throw new HttpError(400, `${field} must be ${min}-${max} characters`);
  return v;
}
