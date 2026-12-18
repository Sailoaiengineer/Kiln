// GitHub and Google sign-in (authorization-code flow). The state is single use, expires after 10 minutes,
// and must match a cookie set on the same browser at /start, so a callback cannot be replayed into someone else's browser (login CSRF).
import { randomBytes } from 'node:crypto';
import { HttpError } from '../../lib/http.js';
import { createSession } from '../../lib/access.js';

const STATE_MS = 10 * 60e3;
const MAX_STATES = 5000; // pending logins held at once; the oldest is dropped first, so /start cannot grow memory without limit
const COOKIE = 'kiln_oauth';
const TIMEOUT_MS = 10e3;
const PROVIDERS = {
  github: {
    authorize: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    scope: 'read:user user:email',
  },
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
  },
};

export const providerConfigured = (c) => Boolean(c?.clientId && c?.clientSecret);

class OAuthError extends Error {
  constructor(code) { super(code); this.code = code; }
}

// Any non-2xx or non-JSON reply from a provider is a provider_error. Never log the body: it can carry tokens.
async function call(f, url, init = {}) {
  const r = await f(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const data = r.ok ? await r.json().catch(() => null) : null;
  if (!data) throw new OAuthError('provider_error');
  return data;
}

async function githubProfile(cfg, code, redirectUri, f) {
  const tok = await call(f, PROVIDERS.github.token, {
    method: 'POST',
    headers: { accept: 'application/json' },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, code, redirect_uri: redirectUri }),
  });
  if (!tok.access_token) throw new OAuthError('provider_error');
  const headers = { authorization: `Bearer ${tok.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'kiln' };
  const user = await call(f, 'https://api.github.com/user', { headers });
  if (user.id == null) throw new OAuthError('provider_error');
  const emails = await call(f, 'https://api.github.com/user/emails', { headers });
  const primary = emails.find((e) => e.primary && e.verified);
  if (!primary) throw new OAuthError('email_unverified');
  return { subject: String(user.id), email: primary.email, name: user.name || user.login };
}

async function googleProfile(cfg, code, redirectUri, f) {
  const tok = await call(f, PROVIDERS.google.token, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: cfg.clientId, client_secret: cfg.clientSecret, code, redirect_uri: redirectUri }),
  });
  const info = await call(f, 'https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${tok.access_token}` } });
  if (info.email_verified !== true) throw new OAuthError('email_unverified');
  if (!info.sub) throw new OAuthError('provider_error');
  return { subject: String(info.sub), email: info.email, name: info.name };
}

// Pending OAuth logins: state -> { provider, exp }. Entries expire after STATE_MS; take() removes the entry, so a state works once.
// shortcut: in memory, so pending logins are lost on restart and not shared across instances.
export function createStateStore({ ttlMs = STATE_MS, max = MAX_STATES } = {}) {
  const m = new Map(); // insertion-ordered, and every entry has the same ttl, so expired entries sit at the front
  return {
    put(state, provider) {
      const now = Date.now();
      for (const [k, v] of m) { if (v.exp > now) break; m.delete(k); }
      while (m.size >= max) m.delete(m.keys().next().value);
      m.set(state, { provider, exp: now + ttlMs });
    },
    take(state) {
      const entry = m.get(state);
      m.delete(state);
      return entry;
    },
    get size() { return m.size; },
  };
}

const cookieValue = (req, name) => req.headers.cookie?.split('; ').find((c) => c.startsWith(name + '='))?.slice(name.length + 1);

export function mountOAuth(ctx, { findOrCreateUser }) {
  const { router, config } = ctx;
  const states = createStateStore();
  const secure = config.publicUrl.startsWith('https:') ? '; Secure' : '';
  const providerOf = (name) => (Object.hasOwn(PROVIDERS, name) && providerConfigured(config[name]) ? PROVIDERS[name] : null);
  const redirectUri = (p) => `${config.publicUrl}/api/auth/oauth/${p}/callback`;

  // Success and failure both land on the SPA; the fragment never reaches the server or the Referer header.
  const toApp = (res, fragment) => {
    res.writeHead(302, {
      location: `${config.publicUrl}/#${fragment}`,
      'cache-control': 'no-store',
      'set-cookie': `${COOKIE}=; Max-Age=0; Path=/api/auth/oauth; HttpOnly; SameSite=Lax${secure}`,
    });
    res.end();
  };

  router.get('/api/auth/oauth/:provider/start', ({ res, params }) => {
    const p = params.provider;
    const def = providerOf(p);
    if (!def) throw new HttpError(404, 'Provider not configured');
    const state = randomBytes(24).toString('base64url');
    states.put(state, p);
    const q = new URLSearchParams({
      client_id: config[p].clientId, redirect_uri: redirectUri(p), response_type: 'code', scope: def.scope, state,
    });
    res.writeHead(302, {
      location: `${def.authorize}?${q}`,
      'cache-control': 'no-store',
      'set-cookie': `${COOKIE}=${state}; Max-Age=600; Path=/api/auth/oauth; HttpOnly; SameSite=Lax${secure}`,
    });
    res.end();
  }, { public: true });

  router.get('/api/auth/oauth/:provider/callback', async ({ req, res, params, query }) => {
    const p = params.provider;
    if (!providerOf(p)) throw new HttpError(404, 'Provider not configured');
    const fail = (code) => { ctx.log('warn', `oauth ${p} failed: ${code}`); toApp(res, `auth-error=${code}`); };
    const entry = states.take(query.state);
    if (!entry || entry.provider !== p || entry.exp < Date.now() || cookieValue(req, COOKIE) !== query.state) return fail('state');
    if (query.error) return fail('denied');
    if (!query.code) return fail('missing_code');
    try {
      const f = ctx.fetch ?? globalThis.fetch;
      const profile = p === 'github'
        ? await githubProfile(config.github, query.code, redirectUri(p), f)
        : await googleProfile(config.google, query.code, redirectUri(p), f);
      const email = String(profile.email ?? '').trim().toLowerCase();
      if (!email.includes('@')) throw new OAuthError('provider_error');
      const user = findOrCreateUser({ provider: p, subject: profile.subject, email, name: String(profile.name || email.split('@')[0]).slice(0, 80) });
      if (!user) throw new OAuthError('email_in_use');
      toApp(res, `auth=${createSession(ctx.db, user.id)}`);
    } catch (e) {
      fail(e instanceof OAuthError ? e.code : 'provider_error');
    }
  }, { public: true });
}
