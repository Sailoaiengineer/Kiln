import { test } from 'node:test';
import assert from 'node:assert/strict';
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

test('login is rate limited: 5 failures per ip and email, then 429 with Retry-After', () => withApp({}, async (t) => {
  const e = uniq('limit');
  await signup(t, e);
  for (let i = 0; i < 5; i++) assert.equal((await t.api('POST', '/api/auth/login', { email: e, password: 'wrong-wrong' })).status, 401);
  const blocked = await fetch(`${t.base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: e, password: PW }),
  });
  assert.equal(blocked.status, 429);
  const secs = Number(blocked.headers.get('retry-after'));
  assert.ok(secs > 800 && secs <= 900, `retry-after ${secs}`);
  assert.equal((await t.api('POST', '/api/auth/login', { email: uniq('other'), password: PW })).status, 401);
}));

test('a successful login clears the failure count', () => withApp({}, async (t) => {
  const e = uniq('reset');
  await signup(t, e);
  for (let i = 0; i < 4; i++) await t.api('POST', '/api/auth/login', { email: e, password: 'wrong-wrong' });
  assert.equal((await t.api('POST', '/api/auth/login', { email: e, password: PW })).status, 200);
  for (let i = 0; i < 4; i++) await t.api('POST', '/api/auth/login', { email: e, password: 'wrong-wrong' });
  assert.equal((await t.api('POST', '/api/auth/login', { email: e, password: PW })).status, 200);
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
    'https://api.github.com/user': () => ({ login: 'octo', name: null }),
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

test('GitHub callback links to an existing account with the same verified email', () => withApp(OAUTH, async (t) => {
  const { base, app } = t;
  const existing = (await signup(t, 'linked@example.com')).data.user;
  app.ctx.fetch = providerFetch({
    'https://github.com/login/oauth/access_token': () => ({ access_token: 'gho_link' }),
    'https://api.github.com/user': () => ({ login: 'linked', name: 'Linked' }),
    'https://api.github.com/user/emails': () => [{ email: 'linked@example.com', primary: true, verified: true }],
  });
  const s = await oauthStart(base, 'github');
  const loc = await oauthCallback(base, 'github', { code: 'c', state: s.state }, s.cookie);
  const token = new URLSearchParams(loc.hash.slice(1)).get('auth');
  assert.equal((await t.api('GET', '/api/auth/me', undefined, token)).data.user.id, existing.id);
}));

test('GitHub with no primary verified email is rejected', () => withApp(OAUTH, async (t) => {
  const { base, app } = t;
  app.ctx.fetch = providerFetch({
    'https://github.com/login/oauth/access_token': () => ({ access_token: 'gho_unv' }),
    'https://api.github.com/user': () => ({ login: 'unv' }),
    'https://api.github.com/user/emails': () => [{ email: 'unv@example.com', primary: true, verified: false }],
  });
  const s = await oauthStart(base, 'github');
  assert.equal((await oauthCallback(base, 'github', { code: 'c', state: s.state }, s.cookie)).hash, '#auth-error=email_unverified');
  assert.equal(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?').get('unv@example.com').n, 0);
}));

test('Google callback signs in with a verified email and rejects an unverified one', () => withApp(OAUTH, async (t) => {
  const { base, app } = t;
  const userinfo = { email: 'g.user@example.com', email_verified: true, name: 'G User' };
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
    'https://api.github.com/user': () => ({ login: 'logtest' }),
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
