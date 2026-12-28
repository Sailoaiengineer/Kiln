import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../../test/helpers.js';
import { createMailer } from '../../lib/mailer.js';
import { openDb, migrate } from '../../lib/db.js';
import { coreMigrations } from '../../lib/core-schema.js';
import auth from './index.js';

const PW = 'correct-horse-9';
const NEW_PW = 'battery-staple-42';
const HOUR = 60 * 60e3;
const DAY = 24 * HOUR;
const INVALID = 'This link is invalid or has expired';
const uniq = (tag) => `${tag}.${Math.random().toString(36).slice(2, 10)}@example.com`;

// Boots an app with a log spy; every log call's arguments are collected in `logs` as [level, ...args].
async function withApp(overrides, fn) {
  const logs = [];
  const t = await boot({ log: (...a) => logs.push(a), ...overrides });
  try { await fn(t, logs); } finally { await t.close(); }
}

const signup = (t, e, password = PW) => t.api('POST', '/api/auth/signup', { email: e, name: 'Ada', password });
const outbox = (t) => t.app.ctx.services.mailer.outbox;
// The token carried by the newest mail of this kind. Tests read the link from the console transport's outbox.
const lastToken = (t, kind) => outbox(t).at(-1).text.match(new RegExp(`#${kind}=([\\w-]+)`))[1];
const reset = (t, token, password = NEW_PW) => t.api('POST', '/api/auth/reset', { token, password });
const until = async (fn, ms = 2000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

test('signup mails a verification link that verifies the account once, also when signed out', () => withApp({}, async (t) => {
  const e = uniq('verify');
  const { token, user } = (await signup(t, e)).data;
  assert.equal(user.email, e);
  assert.equal((await t.api('GET', '/api/auth/me', undefined, token)).data.user.emailVerified, false);

  const mail = outbox(t).at(-1);
  assert.equal(mail.to, e);
  assert.equal(mail.subject, 'Verify your Kiln email');
  assert.match(mail.text, /^Open this link .+\n\nhttp:\/\/localhost:5173\/#verify=[\w-]{40,}\n\nIf you didn't ask for this, ignore this email\.$/);

  const tok = lastToken(t, 'verify');
  const ok = await t.api('POST', '/api/auth/verify', { token: tok });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.ok, true);
  assert.equal(ok.data.user.email, e);
  assert.equal(ok.data.user.emailVerified, true);
  assert.equal((await t.api('GET', '/api/auth/me', undefined, token)).data.user.emailVerified, true);

  const again = await t.api('POST', '/api/auth/verify', { token: tok });
  assert.equal(again.status, 400);
  assert.equal(again.data.error, INVALID);
}));

test('verify rejects bad, missing, malformed and reset-kind tokens with the same message', () => withApp({}, async (t) => {
  const e = uniq('bad');
  await signup(t, e);
  for (const body of [{ token: 'nope' }, {}, { token: 42 }, { token: 'x'.repeat(101) }]) {
    const r = await t.api('POST', '/api/auth/verify', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.data.error, INVALID);
  }
  await t.api('POST', '/api/auth/forgot', { email: e });
  const r = await t.api('POST', '/api/auth/verify', { token: lastToken(t, 'reset') });
  assert.equal(r.status, 400, 'a reset token never verifies an email');
}));

test('a verify link works for 24 hours and no longer', (nt) => withApp({}, async (t) => {
  nt.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await signup(t, uniq('day-ok'));
  nt.mock.timers.tick(DAY - 60e3);
  assert.equal((await t.api('POST', '/api/auth/verify', { token: lastToken(t, 'verify') })).status, 200, 'inside 24 hours');

  await signup(t, uniq('day-old'));
  nt.mock.timers.tick(DAY + 1);
  const expired = await t.api('POST', '/api/auth/verify', { token: lastToken(t, 'verify') });
  assert.equal(expired.status, 400);
  assert.equal(expired.data.error, INVALID);
}));

test('resend mails a new link, is 409 once verified, and is limited to 3 an hour', () => withApp({}, async (t) => {
  const e = uniq('resend');
  const { token } = (await signup(t, e)).data;
  assert.equal((await t.api('POST', '/api/auth/verify/send')).status, 401, 'signed in only');

  const sent = outbox(t).length;
  for (let i = 0; i < 3; i++) assert.equal((await t.api('POST', '/api/auth/verify/send', undefined, token)).status, 200, `resend ${i + 1}`);
  assert.equal(outbox(t).length, sent + 3);
  assert.notEqual(lastToken(t, 'verify'), outbox(t).at(-2).text.match(/#verify=([\w-]+)/)[1], 'each resend has its own link');

  const limited = await fetch(`${t.base}/api/auth/verify/send`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  assert.equal(limited.status, 429);
  const secs = Number(limited.headers.get('retry-after'));
  assert.ok(secs > 3500 && secs <= 3600, `retry-after ${secs}`);

  // A verified account gets 409 even while over the resend limit, because the check runs first.
  assert.equal((await t.api('POST', '/api/auth/verify', { token: lastToken(t, 'verify') })).status, 200);
  const done = await t.api('POST', '/api/auth/verify/send', undefined, token);
  assert.equal(done.status, 409);
  assert.equal(done.data.error, 'Email already verified');
}));

test('forgot answers the same for known and unknown emails and mails only the known one', () => withApp({}, async (t) => {
  const e = uniq('forgot');
  await signup(t, e);
  const known = await t.api('POST', '/api/auth/forgot', { email: ` ${e.toUpperCase()} ` });
  const unknown = await t.api('POST', '/api/auth/forgot', { email: uniq('ghost') });
  assert.equal(known.status, 200);
  assert.deepEqual(known.data, { ok: true });
  assert.deepEqual(unknown, known);

  const resets = outbox(t).filter((m) => m.subject === 'Reset your Kiln password');
  assert.equal(resets.length, 1);
  assert.equal(resets[0].to, e);
  assert.match(resets[0].text, /#reset=[\w-]{40,}/);

  assert.equal((await t.api('POST', '/api/auth/forgot', {})).status, 400, 'a missing address is a plain input error');
}));

test('forgot is limited per address (3 an hour) the same way for known and unknown emails', () => withApp({}, async (t) => {
  const e = uniq('limit-known');
  await signup(t, e);
  const ghost = uniq('limit-ghost');
  for (let i = 0; i < 3; i++) {
    assert.equal((await t.api('POST', '/api/auth/forgot', { email: e })).status, 200);
    assert.equal((await t.api('POST', '/api/auth/forgot', { email: ghost })).status, 200);
  }
  const k = await t.api('POST', '/api/auth/forgot', { email: e });
  const g = await t.api('POST', '/api/auth/forgot', { email: ghost });
  assert.equal(k.status, 429);
  assert.deepEqual(g, k, 'the limit message does not reveal existence');
}));

test('forgot is limited to 10 requests per IP per hour', () => withApp({}, async (t) => {
  for (let i = 0; i < 10; i++) assert.equal((await t.api('POST', '/api/auth/forgot', { email: uniq('ip') })).status, 200);
  const r = await fetch(`${t.base}/api/auth/forgot`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: uniq('ip') }),
  });
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get('retry-after')) > 3500);
}));

test('reset sets the password, verifies the email, signs out every session, and works once; a newer link kills older ones', () => withApp({}, async (t) => {
  const e = uniq('reset');
  const a = (await signup(t, e)).data.token;
  const b = (await t.api('POST', '/api/auth/login', { email: e, password: PW })).data.token;

  await t.api('POST', '/api/auth/forgot', { email: e });
  const older = lastToken(t, 'reset');
  await t.api('POST', '/api/auth/forgot', { email: e });
  const newer = lastToken(t, 'reset');
  assert.notEqual(older, newer);

  assert.equal((await reset(t, older)).status, 400, 'the older link is dead');
  const ok = await reset(t, newer);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data, { ok: true });

  assert.equal((await t.api('GET', '/api/auth/me', undefined, a)).status, 401);
  assert.equal((await t.api('GET', '/api/auth/me', undefined, b)).status, 401);
  assert.equal((await t.api('POST', '/api/auth/login', { email: e, password: PW })).status, 401);
  const login = await t.api('POST', '/api/auth/login', { email: e, password: NEW_PW });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.email, e);
  assert.equal((await t.api('GET', '/api/auth/me', undefined, login.data.token)).data.user.emailVerified, true);

  const again = await reset(t, newer, 'third-pass-11');
  assert.equal(again.status, 400, 'single use');
  assert.equal(again.data.error, INVALID);
}));

test('a weak password is refused without using the reset link; a bad token gets the invalid-link message', () => withApp({}, async (t) => {
  const e = uniq('weakreset');
  await signup(t, e);
  await t.api('POST', '/api/auth/forgot', { email: e });
  const tok = lastToken(t, 'reset');

  const weak = await reset(t, tok, 'short-9');
  assert.equal(weak.status, 400);
  assert.equal(weak.data.error, 'password must be 10-200 characters');
  assert.equal((await reset(t, 'bogus-token', NEW_PW)).data.error, INVALID);
  assert.equal((await reset(t, tok, NEW_PW)).status, 200, 'the link still works after the weak attempt');
}));

test('a reset link expires after one hour', (nt) => withApp({}, async (t) => {
  nt.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const e = uniq('reset-expire');
  await signup(t, e);
  await t.api('POST', '/api/auth/forgot', { email: e });
  const tok = lastToken(t, 'reset');
  nt.mock.timers.tick(HOUR + 1000);
  const r = await reset(t, tok);
  assert.equal(r.status, 400);
  assert.equal(r.data.error, INVALID);
}));

test('the resend transport posts the mail to the Resend API with the key; a failed send is logged without the address or key', (nt) => withApp({
  publicUrl: 'https://kiln.test',
  mail: { transport: 'resend', from: 'Kiln <no-reply@kiln.test>', resendApiKey: 'resend-test-key' },
}, async (t, logs) => {
  const real = globalThis.fetch;
  const calls = [];
  let status = 200;
  nt.mock.method(globalThis, 'fetch', async (url, init) => {
    if (!String(url).startsWith('https://api.resend.com/')) return real(url, init);
    calls.push({ url, init });
    return new Response('{}', { status });
  });

  const e = uniq('transport');
  assert.equal((await signup(t, e)).status, 200);
  assert.equal(calls.length, 1, 'signup sent one mail through the transport');
  const { url, init } = calls[0];
  assert.equal(url, 'https://api.resend.com/emails');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.authorization, 'Bearer resend-test-key');
  const body = JSON.parse(init.body);
  assert.equal(body.from, 'Kiln <no-reply@kiln.test>');
  assert.equal(body.to, e);
  assert.equal(body.subject, 'Verify your Kiln email');
  assert.match(body.text, /https:\/\/kiln\.test\/#verify=[\w-]{40,}/);
  assert.match(body.html, /#verify=/);

  status = 500;
  const failing = uniq('failing');
  assert.equal((await signup(t, failing)).status, 200, 'the request does not wait for or report the send');
  await until(() => logs.some((l) => l[0] === 'error'));
  const err = logs.find((l) => l[0] === 'error');
  assert.equal(err[1], 'mail "Verify your Kiln email" not sent: mail provider answered 500');
  const text = JSON.stringify(logs);
  assert.ok(!text.includes(failing), 'no address in the log');
  assert.ok(!text.includes('resend-test-key'), 'no key in the log');
}));

test('the console outbox keeps the last 50 mails', async () => {
  const m = createMailer({ mail: { transport: 'console', from: 'x' } }, () => {});
  for (let i = 0; i < 52; i++) await m.send({ to: `a${i}@x.test`, subject: 's', text: 't' });
  assert.equal(m.outbox.length, 50);
  assert.equal(m.outbox[0].to, 'a2@x.test');
});

test('createMailer refuses an unknown transport and resend without a key at boot', () => {
  assert.throws(() => createMailer({ mail: { transport: 'sms' } }, () => {}), /KILN_MAIL_TRANSPORT must be console or resend/);
  assert.throws(() => createMailer({ mail: { transport: 'resend', resendApiKey: '' } }, () => {}), /KILN_RESEND_API_KEY is required/);
});

test('production with the console transport warns at boot', () => {
  const env = process.env.NODE_ENV;
  const logs = [];
  process.env.NODE_ENV = 'production';
  try { createMailer({ mail: { transport: 'console', from: 'x' } }, (...a) => logs.push(a)); } finally {
    if (env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = env;
  }
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], 'warn');
  assert.match(logs[0][1], /KILN_MAIL_TRANSPORT=console in production/);
});

test('auth-002 marks existing OAuth-only accounts verified and leaves password accounts unverified', () => {
  const db = openDb(':memory:');
  migrate(db, coreMigrations);
  migrate(db, auth.migrations.slice(0, 1));
  db.prepare(`INSERT INTO users (id, email, name, password_hash, created_at) VALUES
    ('u_oauth', 'o@example.com', 'O', NULL, 0), ('u_pw', 'p@example.com', 'P', 'scrypt$x', 0)`).run();
  migrate(db, auth.migrations);
  const flags = Object.fromEntries(db.prepare('SELECT id, email_verified FROM users').all().map((r) => [r.id, r.email_verified]));
  assert.deepEqual(flags, { u_oauth: 1, u_pw: 0 });
  db.close();
});

test('the resend transport sends at most perSec mails a second and tries a 429 again', async (nt) => {
  const times = []; let first = true;
  nt.mock.method(globalThis, 'fetch', async () => {
    times.push(Date.now());
    if (first) { first = false; return new Response('{}', { status: 429, headers: { 'retry-after': '1' } }); }
    return new Response('{}', { status: 200 });
  });
  const m = createMailer({ mail: { transport: 'resend', from: 'Kiln <no-reply@kiln.test>', resendApiKey: 'k', perSec: 10 } }, () => {});
  const t0 = Date.now();
  await Promise.all([1, 2, 3].map((i) => m.send({ to: `a${i}@x.test`, subject: 's', text: 't' })));
  assert.equal(times.length, 4, 'three mails, the first one twice');
  const [a, b, c] = times.slice(0, 3).map((t) => t - t0);
  assert.ok(a < 50 && b >= 90 && c >= 190, `spaced 100 ms apart: ${a}, ${b}, ${c}`);
  assert.ok(times[3] - times[0] >= 990, 'the 429 waited its Retry-After');
});
