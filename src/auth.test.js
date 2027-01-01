import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { verifyEmail, resendVerification, forgotPassword, resetPassword, claimLocalSession, ensureLocalSession, isLocalOnly } from './auth.js';
import { ApiError } from './api.js';

const realFetch = globalThis.fetch;
const realStorage = globalThis.localStorage;
afterEach(() => { globalThis.fetch = realFetch; globalThis.localStorage = realStorage; });

// Fake fetch: records each call and answers with the given status and JSON body. token is the stored session token, or null when signed out.
function stub(status, body, token = null) {
  const calls = [];
  globalThis.localStorage = { getItem: (k) => (k === 'kiln.token' ? token : null), setItem() {}, removeItem() {} };
  globalThis.fetch = async (url, init) => {
    calls.push({ url, method: init.method, auth: init.headers.authorization, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    return new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return calls;
}

const TOKEN = 'Ab3_-'.repeat(8) + 'Zz9';
const USER = { id: 'u1', email: 'a@b.co', emailVerified: true };

test('verifyEmail posts the token, works signed out, and returns the user', async () => {
  const calls = stub(200, { ok: true, user: USER });
  assert.deepEqual(await verifyEmail(TOKEN), USER);
  assert.equal(calls[0].url, '/api/auth/verify');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, { token: TOKEN });
  assert.equal(calls[0].auth, undefined, 'no session token is sent when signed out');
});

test('verifyEmail sends the session token when signed in', async () => {
  const calls = stub(200, { ok: true, user: USER }, 'session-token-123');
  await verifyEmail(TOKEN);
  assert.equal(calls[0].auth, 'Bearer session-token-123');
});

test('verifyEmail rejects a bad, used or expired link with the server message', async () => {
  stub(400, { error: 'This link is invalid or has expired' });
  await assert.rejects(verifyEmail(TOKEN), (e) => e instanceof ApiError && e.status === 400 && e.message === 'This link is invalid or has expired');
});

test('resendVerification posts to the verify/send route for the signed-in user', async () => {
  const calls = stub(200, { ok: true }, 'session-token-123');
  assert.deepEqual(await resendVerification(), { ok: true });
  assert.equal(calls[0].url, '/api/auth/verify/send');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].auth, 'Bearer session-token-123');
});

test('resendVerification surfaces 409 (already verified) and 429 (rate limited)', async () => {
  stub(409, { error: 'Email already verified' }, 'session-token-123');
  await assert.rejects(resendVerification(), (e) => e.status === 409 && e.message === 'Email already verified');
  stub(429, { error: 'Too many requests' }, 'session-token-123');
  await assert.rejects(resendVerification(), (e) => e.status === 429);
});

test('forgotPassword posts the email and resolves ok, signed out', async () => {
  const calls = stub(200, { ok: true });
  assert.deepEqual(await forgotPassword('a@b.co'), { ok: true });
  assert.equal(calls[0].url, '/api/auth/forgot');
  assert.deepEqual(calls[0].body, { email: 'a@b.co' });
  assert.equal(calls[0].auth, undefined);
});

test('forgotPassword surfaces rate limiting', async () => {
  stub(429, { error: 'Too many requests' });
  await assert.rejects(forgotPassword('a@b.co'), (e) => e.status === 429);
});

test('resetPassword posts the token and new password and resolves ok', async () => {
  const calls = stub(200, { ok: true });
  assert.deepEqual(await resetPassword(TOKEN, 'new-long-password'), { ok: true });
  assert.equal(calls[0].url, '/api/auth/reset');
  assert.deepEqual(calls[0].body, { token: TOKEN, password: 'new-long-password' });
});

test('resetPassword keeps the server error for a bad link and for a weak password', async () => {
  stub(400, { error: 'This link is invalid or has expired' });
  await assert.rejects(resetPassword(TOKEN, 'new-long-password'), (e) => e.status === 400 && e.message === 'This link is invalid or has expired');
  stub(400, { error: 'Password must be at least 10 characters' });
  await assert.rejects(resetPassword(TOKEN, 'short'), (e) => e.status === 400 && /at least 10/.test(e.message));
});

test('claimLocalSession trades the desktop secret for a session, and sends nothing without the desktop bridge', async () => {
  const realWindow = globalThis.window;
  try {
    const secret = 'S'.repeat(43);
    globalThis.window = { kilnDesktop: { localSecret: async () => secret } };
    const calls = stub(200, { token: TOKEN, user: { id: 'u1', local: true } });
    assert.equal((await claimLocalSession()).id, 'u1');
    assert.equal(calls[0].url, '/api/auth/local');
    assert.deepEqual(calls[0].body, { secret });
    assert.equal(isLocalOnly(), true);

    stub(401, { error: 'Sign-in secret is wrong or was already used' });
    assert.equal(await claimLocalSession(), null, 'a refused secret gives no user and no error');

    globalThis.window = {};
    const none = stub(200, {});
    assert.equal(await claimLocalSession(), null);
    assert.equal(none.length, 0, 'a team server page in a browser sends no secret');
  } finally {
    globalThis.window = realWindow;
  }
});

test('ensureLocalSession keeps a live session, and trades the secret again when the server refuses the stored token', async () => {
  const realWindow = globalThis.window;
  try {
    globalThis.window = { kilnDesktop: { localSecret: async () => 'S'.repeat(43) } };
    const calls = stub(200, { user: { local: true } }, 'live-token');
    assert.equal(await ensureLocalSession(), null);
    assert.deepEqual(calls.map((c) => c.url), ['/api/auth/me']);
    assert.equal(isLocalOnly(), true);

    const seen = [];
    globalThis.fetch = async (url) => {
      seen.push(url);
      if (url === '/api/auth/me') return new Response('{"error":"Sign in required"}', { status: 401, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ token: TOKEN, user: { id: 'u2', local: true } }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    assert.equal((await ensureLocalSession()).id, 'u2');
    assert.deepEqual(seen, ['/api/auth/me', '/api/auth/local']);
  } finally {
    globalThis.window = realWindow;
  }
});
