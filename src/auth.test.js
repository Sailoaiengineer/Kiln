import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { verifyEmail, resendVerification, forgotPassword, resetPassword } from './auth.js';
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
