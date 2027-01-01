import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { boot } from '../../test/helpers.js';

const PW = 'correct-horse-9';
const NEW_PW = 'battery-staple-42';
const PALETTE = ['#F97316', '#A78BFA', '#34D399', '#F472B6', '#60A5FA', '#FBBF24', '#22D3EE', '#F87171'];
const uniq = (tag) => `${tag}.${Math.random().toString(36).slice(2, 10)}@example.com`;
const OAUTH = {
  publicUrl: 'https://kiln.test',
  github: { clientId: 'gh-client', clientSecret: 'gh-secret-value' },
  google: { clientId: 'g-client', clientSecret: 'g-secret-value' },
};

// Boots an app with a log spy; every log call's arguments are collected in `logs`.
async function withApp(overrides, fn) {
  const logs = [];
  const t = await boot({ log: (...a) => logs.push(a), ...overrides });
  try { await fn(t, logs); } finally { await t.close(); }
}

const signup = (t, e, password = PW) => t.api('POST', '/api/auth/signup', { email: e, name: 'Ada', password });

// Replaces the provider HTTP calls. Keys are exact URLs; a handler returns the JSON body.
// Plain fetch so a test can set X-Forwarded-For and read response headers.
const loginFrom = (base, body, xff) => fetch(`${base}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(xff ? { 'x-forwarded-for': xff } : {}) }, body: JSON.stringify(body),
});

const providerFetch = (routes) => async (url, init) => {
  const h = routes[url];
  if (!h) throw new Error(`unmocked ${url}`);
  return new Response(JSON.stringify(h(init)), { status: 200, headers: { 'content-type': 'application/json' } });
};

// Starts an OAuth flow over HTTP and returns the state plus the cookie the browser would keep.
async function oauthStart(base, provider) {
  const r = await fetch(`${base}/api/auth/oauth/${provider}/start`, { redirect: 'manual' });
  const location = new URL(r.headers.get('location') ?? 'http://invalid/');
  return { status: r.status, location, state: location.searchParams.get('state'), cookie: r.headers.getSetCookie()[0]?.split(';')[0] };
}

async function oauthCallback(base, provider, params, cookie) {
  const r = await fetch(`${base}/api/auth/oauth/${provider}/callback?${new URLSearchParams(params)}`, {
    redirect: 'manual', headers: cookie ? { cookie } : {},
  });
  return new URL(r.headers.get('location'));
}

test('signup returns a token and user, stores a scrypt hash, logout revokes the token', () => withApp({}, async ({ api, app }) => {
  const e = uniq('ada');
  const s = await api('POST', '/api/auth/signup', { email: ` ${e.toUpperCase()} `, name: 'Ada', password: PW });
  assert.equal(s.status, 200);
  assert.match(s.data.token, /^[\w-]{40,}$/);
  assert.equal(s.data.user.email, e);
  assert.ok(PALETTE.includes(s.data.user.color));
  assert.equal(s.data.user.password_hash, undefined);
  const row = app.ctx.db.prepare('SELECT password_hash FROM users WHERE email = ?').get(e);
  assert.match(row.password_hash, /^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.equal((await api('GET', '/api/auth/me', undefined, s.data.token)).data.user.id, s.data.user.id);
  assert.equal((await api('POST', '/api/auth/logout', undefined, s.data.token)).status, 200);
  assert.equal((await api('GET', '/api/auth/me', undefined, s.data.token)).status, 401);
}));

test('signup rejects duplicate email, bad email and out-of-range passwords', () => withApp({}, async (t) => {
  const e = uniq('dup');
  assert.equal((await signup(t, e)).status, 200);
  assert.equal((await signup(t, e.toUpperCase())).status, 409);
  assert.equal((await t.api('POST', '/api/auth/signup', { email: 'not-an-email', name: 'x', password: PW })).status, 400);
  const weak = await signup(t, uniq('weak'), 'short-9');
  assert.equal(weak.status, 400);
  assert.equal(weak.data.error, 'password must be 10-200 characters');
  assert.equal((await signup(t, uniq('long'), 'x'.repeat(201))).status, 400);
}));

test('login succeeds with the right password and fails generically otherwise', () => withApp({}, async (t) => {
  const e = uniq('login');
  await signup(t, e);
  const ok = await t.api('POST', '/api/auth/login', { email: e.toUpperCase(), password: PW });
  assert.equal(ok.status, 200);
  assert.equal((await t.api('GET', '/api/auth/me', undefined, ok.data.token)).data.user.email, e);
  const wrong = await t.api('POST', '/api/auth/login', { email: e, password: 'not-the-password' });
  const unknown = await t.api('POST', '/api/auth/login', { email: uniq('nobody'), password: PW });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.data.error, 'Invalid email or password');
  assert.deepEqual(unknown.data, wrong.data);
  assert.equal(unknown.status, wrong.status);
}));

test('login locks an account after 10 failed attempts for 15 minutes, with Retry-After', () => withApp({}, async (t) => {
  const e = uniq('limit');
  await signup(t, e);
  for (let i = 0; i < 10; i++) assert.equal((await t.api('POST', '/api/auth/login', { email: e, password: 'wrong-wrong' })).status, 401);
  const blocked = await loginFrom(t.base, { email: e, password: PW });
  assert.equal(blocked.status, 429);
  const secs = Number(blocked.headers.get('retry-after'));
  assert.ok(secs > 800 && secs <= 900, `retry-after ${secs}`);
  assert.match((await blocked.json()).error, /^Too many failed attempts\. Try again in 15 minutes\.$/);
  assert.equal((await t.api('POST', '/api/auth/login', { email: uniq('other'), password: PW })).status, 401, 'other accounts are not locked');
}));

test('the account lock lifts when the 15-minute window has passed', (t) => withApp({}, async (ctx) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const e = uniq('clock');
  await signup(ctx, e);
  for (let i = 0; i < 10; i++) await ctx.api('POST', '/api/auth/login', { email: e, password: 'wrong-wrong' });
  assert.equal((await ctx.api('POST', '/api/auth/login', { email: e, password: PW })).status, 429);
  t.mock.timers.tick(15 * 60e3 + 1);
  assert.equal((await ctx.api('POST', '/api/auth/login', { email: e, password: PW })).status, 200);
}));

test('signup allows 5 accounts per IP per hour', () => withApp({}, async (t) => {
  for (let i = 0; i < 5; i++) assert.equal((await signup(t, uniq('burst'))).status, 200, `signup ${i + 1}`);
  const blocked = await fetch(`${t.base}/api/auth/signup`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: uniq('burst'), name: 'x', password: PW }),
  });
  assert.equal(blocked.status, 429);
  const secs = Number(blocked.headers.get('retry-after'));
  assert.ok(secs > 3500 && secs <= 3600, `retry-after ${secs}`);
}));

test('password change locks after 5 wrong current passwords, a success clears the count', () => withApp({}, async (t) => {
  const e = uniq('pwlock');
  const { token } = (await signup(t, e)).data;
  for (let i = 0; i < 4; i++) assert.equal((await t.api('POST', '/api/auth/password', { current: 'wrong-wrong', next: NEW_PW }, token)).status, 403);
  assert.equal((await t.api('POST', '/api/auth/password', { current: PW, next: NEW_PW }, token)).status, 200);
  for (let i = 0; i < 5; i++) assert.equal((await t.api('POST', '/api/auth/password', { current: 'wrong-wrong', next: PW }, token)).status, 403);
  const locked = await t.api('POST', '/api/auth/password', { current: NEW_PW, next: PW }, token);
  assert.equal(locked.status, 429);
  assert.match(locked.data.error, /Too many failed attempts/);
}));

test('an unknown email and a wrong password both run one scrypt check, against the same dummy hash for unknown emails', () => withApp({}, async (t) => {
  const e = uniq('timing');
  await signup(t, e);
  const checks = [];
  const services = t.app.ctx.services.auth;
  const real = services.verifyPassword;
  services.verifyPassword = (password, stored) => { checks.push(stored); return real(password, stored); };
  try {
    assert.equal((await t.api('POST', '/api/auth/login', { email: uniq('ghost'), password: PW })).status, 401);
    const unknownHash = checks.at(-1);
    assert.equal(checks.length, 1, 'unknown email: one hash check');
    assert.match(unknownHash, /^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/, 'compared against a real scrypt hash');
    assert.equal((await t.api('POST', '/api/auth/login', { email: uniq('ghost2'), password: PW })).status, 401);
    assert.equal(checks.at(-1), unknownHash, 'every unknown email is compared against the same dummy');
    assert.equal((await t.api('POST', '/api/auth/login', { email: e, password: 'wrong-wrong' })).status, 401);
    assert.equal(checks.length, 3);
    assert.notEqual(checks.at(-1), unknownHash, 'a known account is checked against its own hash');
  } finally { services.verifyPassword = real; }
}));

test('password change revokes every other session and keeps the current one', () => withApp({}, async (t) => {
  const e = uniq('pw');
  const a = (await signup(t, e)).data.token;
  const b = (await t.api('POST', '/api/auth/login', { email: e, password: PW })).data.token;
  assert.equal((await t.api('POST', '/api/auth/password', { current: 'wrong-wrong', next: NEW_PW }, a)).status, 403);
  assert.equal((await t.api('POST', '/api/auth/password', { current: PW, next: NEW_PW }, a)).status, 200);
  assert.equal((await t.api('GET', '/api/auth/me', undefined, b)).status, 401);
  assert.equal((await t.api('GET', '/api/auth/me', undefined, a)).status, 200);
  assert.equal((await t.api('POST', '/api/auth/login', { email: e, password: PW })).status, 401);
  assert.equal((await t.api('POST', '/api/auth/login', { email: e, password: NEW_PW })).status, 200);
}));

test('PATCH /me validates input and updates profile fields', () => withApp({}, async (t) => {
  const { token } = (await signup(t, uniq('patch'))).data;
  assert.equal((await t.api('PATCH', '/api/auth/me', { color: 'red' }, token)).status, 400);
  assert.equal((await t.api('PATCH', '/api/auth/me', { color: '#GGGGGG' }, token)).status, 400);
  assert.equal((await t.api('PATCH', '/api/auth/me', { name: '   ' }, token)).status, 400);
  assert.equal((await t.api('PATCH', '/api/auth/me', { name: 'x'.repeat(81) }, token)).status, 400);
  assert.equal((await t.api('PATCH', '/api/auth/me', { name: 'Ada' })).status, 401);
  const ok = await t.api('PATCH', '/api/auth/me', { name: 'Ada L', title: 'Engineer', color: '#60a5fa' }, token);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.name, 'Ada L');
  assert.equal(ok.data.user.title, 'Engineer');
  assert.equal(ok.data.user.color, '#60A5FA');
  const cleared = await t.api('PATCH', '/api/auth/me', { title: '' }, token);
  assert.equal(cleared.data.user.title, '');
  assert.equal(cleared.data.user.name, 'Ada L');
}));

test('providers reports configured OAuth providers', async () => {
  await withApp({ github: { clientId: '', clientSecret: '' }, google: { clientId: '', clientSecret: '' } }, async (t) => {
    assert.deepEqual((await t.api('GET', '/api/auth/providers')).data, { github: false, google: false, email: true });
  });
  await withApp(OAUTH, async (t) => {
    assert.deepEqual((await t.api('GET', '/api/auth/providers')).data, { github: true, google: true, email: true });
  });
});

test('OAuth start redirects with a server-side state and a browser cookie', () => withApp(OAUTH, async ({ base }) => {
  const s = await oauthStart(base, 'github');
  assert.equal(s.status, 302);
  assert.equal(s.location.origin + s.location.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(s.location.searchParams.get('client_id'), 'gh-client');
  assert.equal(s.location.searchParams.get('redirect_uri'), 'https://kiln.test/api/auth/oauth/github/callback');
  assert.match(s.state, /^[\w-]{30,}$/);
  assert.match(s.cookie, /^kiln_oauth=[\w-]+$/);
}));

test('OAuth start and callback return 404 for unconfigured or unknown providers', () => withApp({ github: { clientId: '', clientSecret: '' } }, async ({ base }) => {
  assert.equal((await fetch(`${base}/api/auth/oauth/github/start`, { redirect: 'manual' })).status, 404);
  assert.equal((await fetch(`${base}/api/auth/oauth/github/callback?code=x&state=y`, { redirect: 'manual' })).status, 404);
  assert.equal((await fetch(`${base}/api/auth/oauth/gitlab/start`, { redirect: 'manual' })).status, 404);
}));

test('OAuth callback fails on a forged state, on a missing cookie and on replay', () => withApp(OAUTH, async (t) => {
  const { base, app } = t;
  app.ctx.fetch = providerFetch({ 'https://github.com/login/oauth/access_token': () => ({ error: 'bad_verification_code' }) });
  const s = await oauthStart(base, 'github');
  assert.equal((await oauthCallback(base, 'github', { code: 'c', state: 'forged' }, s.cookie)).hash, '#auth-error=state');
  const s2 = await oauthStart(base, 'github');
  assert.equal((await oauthCallback(base, 'github', { code: 'c', state: s2.state }, null)).hash, '#auth-error=state');
  const s3 = await oauthStart(base, 'github');
  assert.equal((await oauthCallback(base, 'github', { code: 'c', state: s3.state }, s3.cookie)).hash, '#auth-error=provider_error');
  assert.equal((await oauthCallback(base, 'github', { code: 'c', state: s3.state }, s3.cookie)).hash, '#auth-error=state');
}));

test('OAuth callback reports a provider denial without signing in', () => withApp(OAUTH, async ({ base }) => {
  const s = await oauthStart(base, 'google');
  const loc = await oauthCallback(base, 'google', { error: 'access_denied', state: s.state }, s.cookie);
  assert.equal(loc.hash, '#auth-error=denied');
}));

test('GitHub callback creates a user from the primary verified email and returns a working token', () => withApp(OAUTH, async (t) => {
  const { base, app } = t;
  app.ctx.fetch = providerFetch({
    'https://github.com/login/oauth/access_token': () => ({ access_token: 'gho_test_token' }),
    'https://api.github.com/user': () => ({ id: 4242, login: 'octo', name: null }),
    'https://api.github.com/user/emails': () => [
      { email: 'backup@example.com', primary: false, verified: true },
      { email: 'Octo@Example.com', primary: true, verified: true },
    ],
  });
  const s = await oauthStart(base, 'github');
  const loc = await oauthCallback(base, 'github', { code: 'the-code', state: s.state }, s.cookie);
  assert.ok(loc.href.startsWith('https://kiln.test/#auth='), loc.href);
  const token = new URLSearchParams(loc.hash.slice(1)).get('auth');
  const me = await t.api('GET', '/api/auth/me', undefined, token);
  assert.equal(me.data.user.email, 'octo@example.com');
  assert.equal(me.data.user.name, 'octo');
  const row = app.ctx.db.prepare('SELECT password_hash FROM users WHERE email = ?').get('octo@example.com');
  assert.equal(row.password_hash, null);
}));

test('desktop handoff: the browser gets a page, the app claims the session once with its secret', () => withApp({ ...OAUTH, oauthHandoff: true }, async (t) => {
  const { base, app } = t;
  const { createHash, randomBytes } = await import('node:crypto');
  app.ctx.fetch = providerFetch({
    'https://oauth2.googleapis.com/token': () => ({ access_token: 'ya29' }),
    'https://openidconnect.googleapis.com/v1/userinfo': () => ({ sub: 'g-77', email: 'Desk@Example.com', email_verified: true, name: 'Desk' }),
  });
  const secret = randomBytes(32).toString('base64url');
  const handoff = createHash('sha256').update(secret).digest('base64url');
  const claim = (s) => t.api('POST', '/api/auth/oauth/handoff', { secret: s });
  assert.deepEqual((await claim(secret)).data, { pending: true });
  const r = await fetch(`${base}/api/auth/oauth/google/start?handoff=${handoff}`, { redirect: 'manual' });
  const state = new URL(r.headers.get('location')).searchParams.get('state');
  const cookie = r.headers.getSetCookie()[0].split(';')[0];
  const cb = await fetch(`${base}/api/auth/oauth/google/callback?code=c&state=${state}`, { redirect: 'manual', headers: { cookie } });
  assert.equal(cb.status, 200);
  assert.equal(cb.headers.get('location'), null, 'no token in a redirect the browser keeps');
  assert.match(await cb.text(), /You are signed in to Kiln/);
  assert.equal((await claim(handoff)).data.pending, true, 'the hash in the browser URL is not the secret');
  const { token } = (await claim(secret)).data;
  assert.equal((await t.api('GET', '/api/auth/me', undefined, token)).data.user.email, 'desk@example.com');
  assert.deepEqual((await claim(secret)).data, { pending: true }, 'single use');
}));

test('desktop handoff: failures reach the app; servers without the flag refuse handoff', async () => {
  await withApp({ ...OAUTH, oauthHandoff: true }, async (t) => {
    const secret = 'a'.repeat(43);
    const { createHash } = await import('node:crypto');
    const handoff = createHash('sha256').update(secret).digest('base64url');
    const r = await fetch(`${t.base}/api/auth/oauth/github/start?handoff=${handoff}`, { redirect: 'manual' });
    const state = new URL(r.headers.get('location')).searchParams.get('state');
    const cookie = r.headers.getSetCookie()[0].split(';')[0];
    const cb = await fetch(`${t.base}/api/auth/oauth/github/callback?error=access_denied&state=${state}`, { redirect: 'manual', headers: { cookie } });
    assert.equal(cb.status, 400);
    assert.deepEqual((await t.api('POST', '/api/auth/oauth/handoff', { secret })).data, { error: 'denied' });
    assert.equal((await fetch(`${t.base}/api/auth/oauth/github/start?handoff=short`, { redirect: 'manual' })).status, 400);
  });
  await withApp(OAUTH, async (t) => {
    assert.equal((await fetch(`${t.base}/api/auth/oauth/github/start?handoff=${'b'.repeat(43)}`, { redirect: 'manual' })).status, 400);
    assert.equal((await t.api('POST', '/api/auth/oauth/handoff', { secret: 'a'.repeat(43) })).status, 404);
  });
});

test('GitHub callback refuses a password account with the same verified email (attack: the stranger owns that password)', () => withApp(OAUTH, async (t) => {
  const { base, app } = t;
  const victim = 'victim@corp.test';
  // Signup never verifies email, so a stranger can hold this address with their own password.
  const existing = (await signup(t, victim, 'stranger-pw-1')).data.user;
  app.ctx.fetch = providerFetch({
    'https://github.com/login/oauth/access_token': () => ({ access_token: 'gho_link' }),
    'https://api.github.com/user': () => ({ id: 77, login: 'linked', name: 'Linked' }),
    'https://api.github.com/user/emails': () => [{ email: victim, primary: true, verified: true }],
  });
  const s = await oauthStart(base, 'github');
  const loc = await oauthCallback(base, 'github', { code: 'c', state: s.state }, s.cookie);
  assert.equal(loc.hash, '#auth-error=email_in_use', 'a password account is never linked');
  assert.equal(new URLSearchParams(loc.hash.slice(1)).get('auth'), null, 'and no session is issued');
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM oauth_identities WHERE user_id = ?').get(existing.id).n, 0);
}));

test('GitHub with no primary verified email is rejected', () => withApp(OAUTH, async (t) => {
  const { base, app } = t;
  app.ctx.fetch = providerFetch({
    'https://github.com/login/oauth/access_token': () => ({ access_token: 'gho_unv' }),
    'https://api.github.com/user': () => ({ id: 98, login: 'unv' }),
    'https://api.github.com/user/emails': () => [{ email: 'unv@example.com', primary: true, verified: false }],
  });
  const s = await oauthStart(base, 'github');
  assert.equal((await oauthCallback(base, 'github', { code: 'c', state: s.state }, s.cookie)).hash, '#auth-error=email_unverified');
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?').get('unv@example.com').n, 0);
}));

test('Google callback signs in with a verified email and rejects an unverified one', () => withApp(OAUTH, async (t) => {
  const { base, app } = t;
  const userinfo = { sub: 'google-sub-1', email: 'g.user@example.com', email_verified: true, name: 'G User' };
  app.ctx.fetch = providerFetch({
    'https://oauth2.googleapis.com/token': () => ({ access_token: 'ya29.test' }),
    'https://openidconnect.googleapis.com/v1/userinfo': () => userinfo,
  });
  const s = await oauthStart(base, 'google');
  const loc = await oauthCallback(base, 'google', { code: 'c', state: s.state }, s.cookie);
  const token = new URLSearchParams(loc.hash.slice(1)).get('auth');
  const me = await t.api('GET', '/api/auth/me', undefined, token);
  assert.equal(me.data.user.email, 'g.user@example.com');
  assert.equal(me.data.user.name, 'G User');

  userinfo.email_verified = false;
  const s2 = await oauthStart(base, 'google');
  assert.equal((await oauthCallback(base, 'google', { code: 'c', state: s2.state }, s2.cookie)).hash, '#auth-error=email_unverified');
}));

test('tokens, passwords, codes and client secrets never reach the log', () => withApp(OAUTH, async (t, logs) => {
  const { base, app } = t;
  const e = uniq('log');
  const tokens = [(await signup(t, e)).data.token];
  tokens.push((await t.api('POST', '/api/auth/login', { email: e, password: PW })).data.token);
  app.ctx.fetch = providerFetch({
    'https://github.com/login/oauth/access_token': () => ({ access_token: 'gho_secret_in_log_test' }),
    'https://api.github.com/user': () => ({ id: 99, login: 'logtest' }),
    'https://api.github.com/user/emails': () => [{ email: 'logtest@example.com', primary: true, verified: true }],
  });
  const s = await oauthStart(base, 'github');
  const ok = await oauthCallback(base, 'github', { code: 'code-in-log-test', state: s.state }, s.cookie);
  tokens.push(new URLSearchParams(ok.hash.slice(1)).get('auth'));
  const s2 = await oauthStart(base, 'github');
  await oauthCallback(base, 'github', { code: 'code-in-log-test', state: 'forged' }, s2.cookie);
  const text = JSON.stringify(logs);
  assert.ok(logs.length > 0, 'the failed callback should have logged');
  for (const tok of tokens) if (typeof tok === 'string' && tok.length > 20) assert.ok(!text.includes(tok), 'token in log');
  for (const secret of [PW, 'gho_secret_in_log_test', 'code-in-log-test', 'gh-secret-value']) assert.ok(!text.includes(secret), `${secret} in log`);
}));

test('ctx.services.auth round-trips hashPassword and verifyPassword', () => withApp({}, async ({ app }) => {
  const { hashPassword, verifyPassword } = app.ctx.services.auth;
  const h = await hashPassword(PW);
  assert.equal(await verifyPassword(PW, h), true);
  assert.equal(await verifyPassword('wrong-wrong-wrong', h), false);
  assert.equal(await verifyPassword(PW, null), false);
}));

test('login per IP: 20 attempts in 10 minutes, and X-Forwarded-For only counts with trustProxy', async () => {
  await withApp({}, async (t) => {
    for (let i = 0; i < 20; i++) assert.equal((await loginFrom(t.base, { email: uniq('ip'), password: PW }, `203.0.113.${i}`)).status, 401);
    const blocked = await loginFrom(t.base, { email: uniq('ip'), password: PW }, '198.51.100.9');
    assert.equal(blocked.status, 429, 'a new X-Forwarded-For gets no new budget without trustProxy');
    const secs = Number(blocked.headers.get('retry-after'));
    assert.ok(secs > 500 && secs <= 600, `retry-after ${secs}`);
  });
  await withApp({ trustProxy: true }, async (t) => {
    for (let i = 0; i < 21; i++) assert.equal((await loginFrom(t.base, { email: uniq('xff'), password: PW }, `203.0.113.${i}`)).status, 401, `client ${i}`);
    for (let i = 0; i < 20; i++) await loginFrom(t.base, { email: uniq('same'), password: PW }, '192.0.2.44');
    assert.equal((await loginFrom(t.base, { email: uniq('same'), password: PW }, '192.0.2.44')).status, 429, 'one forwarded client is still limited');
  });
});

test('OAuth state store: single use, expires, and holds at most max entries', async (t) => {
  const { createStateStore } = await import('./oauth.js');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const store = createStateStore({ ttlMs: 1000, max: 3 });
  store.put('a', 'github'); store.put('b', 'google'); store.put('c', 'github');
  store.put('d', 'github');
  assert.equal(store.size, 3, 'the oldest is dropped at the cap');
  assert.equal(store.take('a'), undefined, 'evicted state is unknown');
  assert.equal(store.take('b')?.provider, 'google');
  assert.equal(store.take('c')?.provider, 'github');
  assert.equal(store.take('c'), undefined, 'a state works once');
  store.put('e', 'github');
  t.mock.timers.tick(1001);
  store.put('f', 'github');
  assert.equal(store.size, 1, 'expired entries are pruned when new ones arrive');
  assert.equal(store.take('e'), undefined);
});

test('a password account with the same email is never linked by Google either, and the sign-in is refused', () => withApp(OAUTH, async (t) => {
  const { base, app } = t;
  const victim = 'victim.google@corp.test';
  const existing = (await signup(t, victim, 'stranger-pw-2')).data.user;
  app.ctx.fetch = providerFetch({
    'https://oauth2.googleapis.com/token': () => ({ access_token: 'ya29.attack' }),
    'https://openidconnect.googleapis.com/v1/userinfo': () => ({ sub: 'google-attacker', email: victim, email_verified: true, name: 'Victim' }),
  });
  const s = await oauthStart(base, 'google');
  const loc = await oauthCallback(base, 'google', { code: 'c', state: s.state }, s.cookie);
  assert.equal(loc.hash, '#auth-error=email_in_use');
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM oauth_identities').get().n, 0, 'no identity is recorded');
  assert.equal((await t.api('POST', '/api/auth/login', { email: victim, password: 'stranger-pw-2' })).data.user.id, existing.id, 'the password account is untouched');
}));

test('an OAuth identity keeps its account when the provider email changes; an OAuth-only account is linked by a new provider', () => withApp(OAUTH, async (t) => {
  const { base, app } = t;
  let email = 'first@example.com';
  app.ctx.fetch = providerFetch({
    'https://github.com/login/oauth/access_token': () => ({ access_token: 'gho_id' }),
    'https://api.github.com/user': () => ({ id: 5150, login: 'ident', name: 'Ident' }),
    'https://api.github.com/user/emails': () => [{ email, primary: true, verified: true }],
    'https://oauth2.googleapis.com/token': () => ({ access_token: 'ya29.link' }),
    'https://openidconnect.googleapis.com/v1/userinfo': () => ({ sub: 'g-ident', email, email_verified: true, name: 'Ident' }),
  });
  const login = async (provider) => {
    const s = await oauthStart(base, provider);
    const loc = await oauthCallback(base, provider, { code: 'c', state: s.state }, s.cookie);
    return new URLSearchParams(loc.hash.slice(1)).get('auth');
  };
  const id = async (token) => (await t.api('GET', '/api/auth/me', undefined, token)).data.user.id;

  const first = await login('github');
  const firstId = await id(first);
  email = 'renamed@example.com';
  assert.equal(await id(await login('github')), firstId, 'same GitHub account id, new email: same user');
  email = 'first@example.com';
  assert.equal(await id(await login('google')), firstId, 'a verified Google email matching an OAuth-only account links to it');
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?').get('renamed@example.com').n, 0, 'no account was created for the new address');
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM oauth_identities WHERE user_id = ?').get(firstId).n, 2, 'GitHub and Google are both linked to it');
}));

test('an OAuth-only account sets its first password without a current one; after that the current password is required', () => withApp(OAUTH, async (t) => {
  const { base } = t;
  t.app.ctx.fetch = providerFetch({
    'https://github.com/login/oauth/access_token': () => ({ access_token: 'gho_pw' }),
    'https://api.github.com/user': () => ({ id: 909, login: 'pwless', name: 'Pwless' }),
    'https://api.github.com/user/emails': () => [{ email: 'pwless@example.com', primary: true, verified: true }],
  });
  const s = await oauthStart(base, 'github');
  const loc = await oauthCallback(base, 'github', { code: 'c', state: s.state }, s.cookie);
  const token = new URLSearchParams(loc.hash.slice(1)).get('auth');
  assert.equal((await t.api('GET', '/api/auth/me', undefined, token)).data.user.hasPassword, false);
  assert.equal((await t.api('POST', '/api/auth/password', { next: NEW_PW }, token)).status, 200, 'there is no current password to give');
  assert.equal((await t.api('GET', '/api/auth/me', undefined, token)).data.user.hasPassword, true);
  assert.equal((await t.api('POST', '/api/auth/password', { next: 'another-pass-7' }, token)).status, 400, 'the current password is required now');
  assert.equal((await t.api('POST', '/api/auth/password', { current: 'wrong-wrong', next: 'another-pass-7' }, token)).status, 403);
  assert.equal((await t.api('POST', '/api/auth/login', { email: 'pwless@example.com', password: NEW_PW })).status, 200, 'the new password signs in by email');
}));

// Signs an account up and verifies its address through the mailed link, as a user would.
async function signupVerified(t, e, password) {
  const { user } = (await signup(t, e, password)).data;
  const link = t.app.ctx.services.mailer.outbox.at(-1).text.match(/#verify=([\w-]+)/)[1];
  assert.equal((await t.api('POST', '/api/auth/verify', { token: link })).status, 200);
  return user;
}

test('an OAuth-created account reports a verified email', () => withApp(OAUTH, async (t) => {
  t.app.ctx.fetch = providerFetch({
    'https://github.com/login/oauth/access_token': () => ({ access_token: 'gho_ver' }),
    'https://api.github.com/user': () => ({ id: 606, login: 'ver', name: 'Ver' }),
    'https://api.github.com/user/emails': () => [{ email: 'ver@example.com', primary: true, verified: true }],
  });
  const s = await oauthStart(t.base, 'github');
  const loc = await oauthCallback(t.base, 'github', { code: 'c', state: s.state }, s.cookie);
  const token = new URLSearchParams(loc.hash.slice(1)).get('auth');
  assert.equal((await t.api('GET', '/api/auth/me', undefined, token)).data.user.emailVerified, true);
}));

test('a verified password account links to a provider-verified email of the same address and keeps its password', () => withApp(OAUTH, async (t) => {
  const { base, app } = t;
  const e = 'linked.owner@corp.test';
  const owner = await signupVerified(t, e, 'owner-pw-1');
  app.ctx.fetch = providerFetch({
    'https://github.com/login/oauth/access_token': () => ({ access_token: 'gho_owner' }),
    'https://api.github.com/user': () => ({ id: 31337, login: 'owner', name: 'Owner' }),
    'https://api.github.com/user/emails': () => [{ email: e, primary: true, verified: true }],
  });
  const s = await oauthStart(base, 'github');
  const loc = await oauthCallback(base, 'github', { code: 'c', state: s.state }, s.cookie);
  const token = new URLSearchParams(loc.hash.slice(1)).get('auth');
  assert.ok(token, loc.href);
  const me = await t.api('GET', '/api/auth/me', undefined, token);
  assert.equal(me.data.user.id, owner.id, 'the sign-in is the existing account');
  assert.equal(me.data.user.hasPassword, true);
  assert.equal((await t.api('POST', '/api/auth/login', { email: e, password: 'owner-pw-1' })).data.user.id, owner.id, 'the password still works');
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM oauth_identities WHERE user_id = ?').get(owner.id).n, 1);
}));

test('a verified password account is refused when the provider did not verify the email', () => withApp(OAUTH, async (t) => {
  const { base, app } = t;
  const e = 'unverified.provider@corp.test';
  await signupVerified(t, e, 'owner-pw-2');
  app.ctx.fetch = providerFetch({
    'https://oauth2.googleapis.com/token': () => ({ access_token: 'ya29.unv' }),
    'https://openidconnect.googleapis.com/v1/userinfo': () => ({ sub: 'g-unv', email: e, email_verified: false, name: 'X' }),
  });
  const s = await oauthStart(base, 'google');
  const loc = await oauthCallback(base, 'google', { code: 'c', state: s.state }, s.cookie);
  assert.equal(loc.hash, '#auth-error=email_unverified');
  assert.equal(new URLSearchParams(loc.hash.slice(1)).get('auth'), null);
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM oauth_identities').get().n, 0, 'no identity is recorded');
}));

// Desktop local mode: the app window trades a one-time secret (set by desktop/server-host.js) for its session.
const LOCAL = { localSignIn: true };
const hashOf = (secret) => createHash('sha256').update(secret).digest('hex');
const newSecret = () => randomBytes(32).toString('base64url');

test('local sign-in creates the one local account from a secret that works once', () => withApp(LOCAL, async ({ api, app }) => {
  const secret = newSecret();
  app.ctx.services.auth.setLocalClaim(hashOf(secret));
  const r = await api('POST', '/api/auth/local', { secret });
  assert.equal(r.status, 200);
  assert.match(r.data.token, /^[\w-]{40,}$/);
  assert.equal(r.data.user.email, 'local@kiln.local');
  assert.equal(r.data.user.local, true);
  assert.equal(r.data.user.emailVerified, true);
  const me = await api('GET', '/api/auth/me', undefined, r.data.token);
  assert.equal(me.data.user.id, r.data.user.id);
  assert.equal(me.data.user.local, true);
  assert.equal((await api('POST', '/api/auth/local', { secret })).status, 401, 'a used secret is refused');
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
}));

test('local sign-in refuses wrong secrets without using up the right one', () => withApp(LOCAL, async ({ api, app }) => {
  const secret = newSecret();
  app.ctx.services.auth.setLocalClaim(hashOf(secret));
  assert.equal((await api('POST', '/api/auth/local', { secret: 'not-the-secret' })).status, 401);
  assert.equal((await api('POST', '/api/auth/local', { secret: 'x'.repeat(201) })).status, 401);
  assert.equal((await api('POST', '/api/auth/local', {})).status, 401);
  assert.equal((await api('POST', '/api/auth/local', { secret: 42 })).status, 401);
  assert.equal((await api('POST', '/api/auth/local', { secret })).status, 200);
}));

test('local sign-in needs a secret the app issued, and is off on a team server', async () => {
  await withApp(LOCAL, async ({ api }) => {
    assert.equal((await api('POST', '/api/auth/local', { secret: newSecret() })).status, 401, 'nothing issued yet');
  });
  await withApp({}, async ({ api, app }) => {
    const secret = newSecret();
    app.ctx.services.auth.setLocalClaim(hashOf(secret));
    assert.equal((await api('POST', '/api/auth/local', { secret })).status, 404);
    const s = await signup({ api }, uniq('team'));
    const me = await api('GET', '/api/auth/me', undefined, s.data.token);
    assert.equal(me.data.user.local, false);
    assert.equal(me.data.user.emailVerified, false, 'a team account still has to verify its email');
  });
});

test('local sign-in opens the one existing account and keeps its id', () => withApp(LOCAL, async ({ api, app }) => {
  const e = uniq('old');
  const old = await signup({ api }, e);
  const secret = newSecret();
  app.ctx.services.auth.setLocalClaim(hashOf(secret));
  const r = await api('POST', '/api/auth/local', { secret });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.id, old.data.user.id);
  assert.equal(r.data.user.email, e);
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
}));

test('with two accounts the local claim is refused, and the normal sign-in stays', () => withApp(LOCAL, async ({ api, app }) => {
  await signup({ api }, uniq('first'));
  await signup({ api }, uniq('second'));
  const secret = newSecret();
  app.ctx.services.auth.setLocalClaim(hashOf(secret));
  const r = await api('POST', '/api/auth/local', { secret });
  assert.equal(r.status, 409);
  assert.equal(r.data.token, undefined);
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);
}));

test('the account the app made has no password, so it stays reachable after another account is added', () => withApp(LOCAL, async ({ api, app }) => {
  const claim = () => { const secret = newSecret(); app.ctx.services.auth.setLocalClaim(hashOf(secret)); return api('POST', '/api/auth/local', { secret }); };
  const first = await claim();
  assert.equal(first.status, 200);
  const second = await api('POST', '/api/auth/signup', { name: 'Bob', email: 'bob@kiln.test', password: 'password-123' });
  assert.ok(second.status < 300, `signup ${second.status}`);
  const again = await claim();
  assert.equal(again.status, 200);
  assert.equal(again.data.user.id, first.data.user.id);
  assert.equal(again.data.user.local, true);
  assert.equal((await api('GET', '/api/auth/me', undefined, second.data.token)).data.user.local, false);
}));
