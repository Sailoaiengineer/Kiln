import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { parseDeepLink, routeFor, findDeepLinkArg, registerProtocol } from '../deeplink.js';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEF'; // 32 chars, same shape as a real invite token
const PID = 'p_AbCdEfGhIj_-'; // 'p_' + 12 chars, same shape as newId('p_')

describe('parseDeepLink accepts', () => {
  const cases = [
    ['invite, real token length', `kiln://invite/${TOKEN}`, { kind: 'invite', token: TOKEN }],
    ['invite, 16 chars (min)', `kiln://invite/${'a'.repeat(16)}`, { kind: 'invite', token: 'a'.repeat(16) }],
    ['invite, 128 chars (max)', `kiln://invite/${'Z'.repeat(128)}`, { kind: 'invite', token: 'Z'.repeat(128) }],
    ['invite, underscore and dash', `kiln://invite/${'_-'.repeat(8)}`, { kind: 'invite', token: '_-'.repeat(8) }],
    ['open, real project id', `kiln://open/${PID}`, { kind: 'open', projectId: PID }],
    ['uppercase scheme (URL lowercases it)', `KILN://invite/${TOKEN}`, { kind: 'invite', token: TOKEN }],
    ['mixed-case scheme', `Kiln://open/${PID}`, { kind: 'open', projectId: PID }],
  ];
  for (const [name, input, want] of cases) {
    it(name, () => assert.deepEqual(parseDeepLink(input), want));
  }
});

describe('parseDeepLink rejects', () => {
  const cases = [
    ['non-string null', null],
    ['non-string undefined', undefined],
    ['non-string number', 42],
    ['non-string object', { href: `kiln://invite/${TOKEN}` }],
    ['empty string', ''],
    ['other scheme https', `https://invite/${TOKEN}`],
    ['other scheme with kiln in path', `https://kiln.app/kiln://invite/${TOKEN}`],
    ['no slashes after scheme', `kiln:invite/${TOKEN}`],
    ['empty host', `kiln:///invite/${TOKEN}`],
    ['bare scheme', 'kiln://'],
    ['unknown action', `kiln://settings/${TOKEN}`],
    ['action in uppercase (host is case-sensitive)', `kiln://INVITE/${TOKEN}`],
    ['action with trailing dot', `kiln://invite./${TOKEN}`],
    ['invite without token', 'kiln://invite/'],
    ['open without id', 'kiln://open'],
    ['extra path segment', `kiln://invite/${TOKEN}/extra`],
    ['trailing slash', `kiln://invite/${TOKEN}/`],
    ['double slash', `kiln://invite//${TOKEN}`],
    ['encoded slash', `kiln://invite/${TOKEN.slice(0, 16)}%2F${TOKEN.slice(16)}`],
    ['percent-encoded token char', `kiln://invite/${TOKEN.slice(0, 20)}%41${TOKEN.slice(23)}`],
    ['query string', `kiln://invite/${TOKEN}?x=1`],
    ['empty query marker', `kiln://invite/${TOKEN}?`],
    ['fragment', `kiln://invite/${TOKEN}#frag`],
    ['empty fragment marker', `kiln://invite/${TOKEN}#`],
    ['userinfo', `kiln://user@invite/${TOKEN}`],
    ['port', `kiln://invite:8080/${TOKEN}`],
    ['empty port', `kiln://invite:/${TOKEN}`],
    ['token 15 chars (below min)', `kiln://invite/${'a'.repeat(15)}`],
    ['token 129 chars (above max)', `kiln://invite/${'a'.repeat(129)}`],
    ['token with dot', `kiln://invite/${'a'.repeat(15)}.`],
    ['token with plus (standard base64)', `kiln://invite/${'a'.repeat(15)}+`],
    ['token with equals padding', `kiln://invite/${'a'.repeat(16)}==`],
    ['token with tilde', `kiln://invite/${'a'.repeat(15)}~`],
    ['project id 11 chars', `kiln://open/p_${'a'.repeat(11)}`],
    ['project id 13 chars', `kiln://open/p_${'a'.repeat(13)}`],
    ['project id without p_ prefix', `kiln://open/x_${'a'.repeat(12)}`],
    ['project id with invalid char', `kiln://open/p_${'a'.repeat(11)}.`],
    ['project id is an invite token', `kiln://open/${TOKEN}`],
    ['project id shape used as invite token (14 chars, below min)', `kiln://invite/${PID}`],
    ['whitespace leading', ` kiln://invite/${TOKEN}`],
    ['whitespace trailing', `kiln://invite/${TOKEN} `],
    ['space inside', `kiln://invite/${TOKEN.slice(0, 10)} ${TOKEN.slice(10)}`],
    ['tab inside host', `kiln://inv\tite/${TOKEN}`],
    ['newline inside token', `kiln://invite/${TOKEN.slice(0, 10)}\n${TOKEN.slice(10)}`],
    ['NUL byte', `kiln://invite/${TOKEN}\u0000`],
    ['DEL byte', `kiln://invite/${TOKEN}\u007f`],
    ['backslash instead of slash', `kiln://invite\\${TOKEN}`],
    ['non-ASCII token', `kiln://invite/${'é'.repeat(20)}`],
    ['longer than 512 chars', `kiln://open/p_${'a'.repeat(600)}`],
  ];
  for (const [name, input] of cases) {
    it(name, () => assert.equal(parseDeepLink(input), null));
  }
});

describe('routeFor', () => {
  it('maps invite to a hash', () => {
    assert.equal(routeFor({ kind: 'invite', token: TOKEN }), `#invite=${TOKEN}`);
  });
  it('maps open to a hash', () => {
    assert.equal(routeFor({ kind: 'open', projectId: PID }), `#open=${PID}`);
  });
  it('round-trips parsed links', () => {
    assert.equal(routeFor(parseDeepLink(`kiln://invite/${TOKEN}`)), `#invite=${TOKEN}`);
    assert.equal(routeFor(parseDeepLink(`kiln://open/${PID}`)), `#open=${PID}`);
  });
  const rejected = [
    ['null', null],
    ['undefined', undefined],
    ['unknown kind', { kind: 'settings', token: TOKEN }],
    ['invite with bad token', { kind: 'invite', token: 'bad token' }],
    ['invite with short token', { kind: 'invite', token: 'short' }],
    ['invite with array token', { kind: 'invite', token: ['a'.repeat(16)] }],
    ['invite with hash injection', { kind: 'invite', token: `${TOKEN}#x` }],
    ['open with bad id', { kind: 'open', projectId: 'p_short' }],
    ['open with number id', { kind: 'open', projectId: 12 }],
  ];
  for (const [name, link] of rejected) {
    it(`returns null for ${name}`, () => assert.equal(routeFor(link), null));
  }
});

describe('findDeepLinkArg', () => {
  it('finds the link after Windows flags', () => {
    const argv = ['C:\\Program Files\\Kiln\\Kiln.exe', '--allow-file-access-from-files', '--enable-logging', `kiln://invite/${TOKEN}`];
    assert.deepEqual(findDeepLinkArg(argv), { kind: 'invite', token: TOKEN });
  });
  it('finds an open link on Linux argv', () => {
    assert.deepEqual(findDeepLinkArg(['/opt/kiln/kiln', '--no-sandbox', `kiln://open/${PID}`]), { kind: 'open', projectId: PID });
  });
  it('skips kiln:// entries that do not parse and takes the next one', () => {
    const argv = ['Kiln.exe', 'kiln://bogus/x', `kiln://open/${PID}`];
    assert.deepEqual(findDeepLinkArg(argv), { kind: 'open', projectId: PID });
  });
  it('returns the first valid link when several are present', () => {
    const argv = ['Kiln.exe', `kiln://open/${PID}`, `kiln://invite/${TOKEN}`];
    assert.deepEqual(findDeepLinkArg(argv), { kind: 'open', projectId: PID });
  });
  it('ignores other schemes', () => {
    assert.equal(findDeepLinkArg(['Kiln.exe', `https://invite/${TOKEN}`]), null);
  });
  it('accepts an uppercase scheme in argv', () => {
    assert.deepEqual(findDeepLinkArg(['Kiln.exe', `KILN://open/${PID}`]), { kind: 'open', projectId: PID });
  });
  it('ignores non-string entries', () => {
    assert.equal(findDeepLinkArg([null, 7, undefined, { x: 1 }]), null);
  });
  it('returns null when no link is present', () => {
    assert.equal(findDeepLinkArg(['electron', '.']), null);
  });
  it('returns null for empty or missing argv', () => {
    assert.equal(findDeepLinkArg([]), null);
    assert.equal(findDeepLinkArg(undefined), null);
  });
});

describe('registerProtocol', () => {
  function fakeApp(result = true) {
    const calls = [];
    return {
      calls,
      setAsDefaultProtocolClient(...args) {
        calls.push(args);
        return result;
      },
    };
  }

  it('dev mode passes execPath and the resolved app path', () => {
    const app = fakeApp();
    const ret = registerProtocol(app, { execPath: '/usr/bin/electron', argv: ['/usr/bin/electron', 'desktop/main.js'], isDefaultApp: true });
    assert.equal(ret, true);
    assert.deepEqual(app.calls, [['kiln', '/usr/bin/electron', [resolve('desktop/main.js')]]]);
  });

  it('dev mode with no app path in argv registers nothing', () => {
    const app = fakeApp();
    const ret = registerProtocol(app, { execPath: '/usr/bin/electron', argv: ['/usr/bin/electron'], isDefaultApp: true });
    assert.equal(ret, false);
    assert.deepEqual(app.calls, []);
  });

  it('packaged mode registers the scheme alone', () => {
    const app = fakeApp();
    registerProtocol(app, { execPath: 'C:\\Kiln\\Kiln.exe', argv: ['C:\\Kiln\\Kiln.exe'], isDefaultApp: false });
    assert.deepEqual(app.calls, [['kiln']]);
  });

  it('passes through a false result from the OS', () => {
    const app = fakeApp(false);
    assert.equal(registerProtocol(app, { execPath: 'x', argv: [], isDefaultApp: false }), false);
  });
});

it('sign-in answers for an extension keep their query; anything else with a query is refused', () => {
  const url = 'kiln://publisher.some-ext/callback?code=a%20b&state=1';
  assert.deepEqual(parseDeepLink(url), { kind: 'extension', url });
  assert.equal(routeFor(parseDeepLink(url)), null);
  for (const bad of ['kiln://open/x?y=1', 'kiln://noname/cb?x=1', 'kiln://a.b/c d', `kiln://a.b/${'x'.repeat(9000)}`, 'http://a.b/c']) assert.equal(parseDeepLink(bad), null, bad);
});
