import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEmailLink, takeEmailLink, bannerView, isLinkInvalid, emailError, passwordProblem, esc } from './email-model.js';

// 43 base64url characters, the shape the server issues (32 random bytes).
const TOKEN = 'Ab3_-'.repeat(8) + 'Zz9';

test('parseEmailLink: a valid verify or reset token', () => {
  assert.deepEqual(parseEmailLink(`verify=${TOKEN}`), { kind: 'verify', token: TOKEN });
  assert.deepEqual(parseEmailLink(`reset=${TOKEN}`), { kind: 'reset', token: TOKEN });
});

test('parseEmailLink: a malformed token keeps the kind but gives no token', () => {
  const bad = [
    'verify=', // empty
    `verify=${TOKEN.slice(1)}`, // 42 characters
    `verify=${TOKEN}A`, // 44 characters
    `verify=${TOKEN.slice(0, 42)}+`, // '+' is not base64url
    `verify=${TOKEN.slice(0, 42)}/`, // '/' is not base64url
    `verify=${TOKEN}=`, // padding is not used
    `reset=${TOKEN}&auth=x`, // extra parameters are not part of the token
    `reset=${TOKEN}\n`,
  ];
  for (const hash of bad) {
    const link = parseEmailLink(hash);
    assert.ok(link, hash);
    assert.equal(link.token, null, hash);
  }
});

test('parseEmailLink: other hashes are not email links', () => {
  for (const hash of ['', 'code', 'open=p_abcdefghijkl', 'verifyx=' + TOKEN, 'auth=' + TOKEN, 'signin']) {
    assert.equal(parseEmailLink(hash), null, hash);
  }
});

test('takeEmailLink: returns the link and replaces the URL without the hash', () => {
  const calls = [];
  const hist = { replaceState: (...a) => calls.push(a) };
  const loc = { hash: `#reset=${TOKEN}`, pathname: '/app/', search: '?x=1' };
  assert.deepEqual(takeEmailLink(loc, hist), { kind: 'reset', token: TOKEN });
  assert.deepEqual(calls, [[null, '', '/app/?x=1']]);
});

test('takeEmailLink: a malformed link is still stripped from the URL', () => {
  const calls = [];
  const hist = { replaceState: (...a) => calls.push(a) };
  const link = takeEmailLink({ hash: '#verify=short', pathname: '/', search: '' }, hist);
  assert.deepEqual(link, { kind: 'verify', token: null });
  assert.deepEqual(calls, [[null, '', '/']]);
});

test('takeEmailLink: ordinary hashes are left alone', () => {
  const calls = [];
  const hist = { replaceState: (...a) => calls.push(a) };
  assert.equal(takeEmailLink({ hash: '#code', pathname: '/', search: '' }, hist), null);
  assert.equal(calls.length, 0);
});

test('bannerView: shown only for a signed-in user who has not verified', () => {
  assert.equal(bannerView({ emailVerified: false }), 'unverified');
  assert.equal(bannerView({ emailVerified: true }), null);
  assert.equal(bannerView({ emailVerified: undefined }), null, 'no banner until /me has answered');
  assert.equal(bannerView({}), null);
});

test('bannerView: a failed link shows the invalid-link message, only while unverified', () => {
  assert.equal(bannerView({ emailVerified: false, linkError: true }), 'link');
  assert.equal(bannerView({ emailVerified: true, linkError: true }), null);
});

test('bannerView: dismissed hides the banner for the session', () => {
  assert.equal(bannerView({ emailVerified: false, dismissed: true }), null);
  assert.equal(bannerView({ emailVerified: false, linkError: true, dismissed: true }), null);
});

test('isLinkInvalid: only the server invalid-link answer counts', () => {
  assert.equal(isLinkInvalid({ status: 400, message: 'This link is invalid or has expired' }), true);
  assert.equal(isLinkInvalid({ status: 400, message: 'Password must be at least 10 characters' }), false, 'a weak password is not a dead link');
  assert.equal(isLinkInvalid({ status: 500, message: 'This link is invalid or has expired' }), false);
  assert.equal(isLinkInvalid(null), false);
});

test('emailError: 429 gets a plain sentence, other errors keep the server text', () => {
  assert.equal(emailError({ status: 429, message: 'Too many' }), 'Too many requests. Please wait a while and try again.');
  assert.equal(emailError({ status: 400, message: 'Use a stronger password' }), 'Use a stronger password');
  assert.equal(emailError({ status: 500 }), 'Something went wrong. Try again.');
  assert.equal(emailError(undefined), 'Something went wrong. Try again.');
});

test('passwordProblem: the signup rule (10 or more) and matching confirmation', () => {
  assert.equal(passwordProblem('short', 'short'), 'Use at least 10 characters.');
  assert.equal(passwordProblem('short', 'other'), 'Use at least 10 characters.', 'length is checked first');
  assert.equal(passwordProblem('long-enough-1', 'long-enough-2'), 'The two passwords don’t match.');
  assert.equal(passwordProblem('long-enough-1', 'long-enough-1'), null);
});

test('esc escapes markup characters', () => {
  assert.equal(esc(`<b a="1">'&'</b>`), '&lt;b a=&quot;1&quot;&gt;&#39;&amp;&#39;&lt;/b&gt;');
  assert.equal(esc(undefined), '');
});
