import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  windowWebPreferences, isAllowedNavigation, externalUrlAction, permissionDecision,
  hardenWebContents, hardenSession, appOriginOf, engineCorsHeaders,
} from '../security.js';

const APP = 'https://kiln.example.com';
const here = dirname(fileURLToPath(import.meta.url));

function fakeContents() {
  const handlers = {};
  return {
    handlers,
    windowOpen: null,
    setWindowOpenHandler(fn) { this.windowOpen = fn; },
    on(name, fn) { (handlers[name] ??= []).push(fn); },
    emit(name, ...args) { for (const fn of handlers[name] ?? []) fn(...args); },
  };
}

function fakeShell(impl) {
  const calls = [];
  return { calls, openExternal(url) { calls.push(url); return impl ? impl(url) : Promise.resolve(); } };
}

function navEvent() {
  return { prevented: false, preventDefault() { this.prevented = true; } };
}

function fakeSession() {
  const s = {};
  s.setPermissionRequestHandler = (fn) => { s.request = fn; };
  s.setPermissionCheckHandler = (fn) => { s.check = fn; };
  s.setDevicePermissionHandler = (fn) => { s.device = fn; };
  return s;
}

describe('windowWebPreferences', () => {
  test('returns the exact hardened preference set', () => {
    assert.deepEqual(windowWebPreferences('/app/preload.cjs'), {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
      preload: '/app/preload.cjs',
    });
  });
});

describe('appOriginOf', () => {
  test('returns scheme, host and port', () => {
    assert.equal(appOriginOf('https://kiln.example.com/p/1?x=2#y'), 'https://kiln.example.com');
    assert.equal(appOriginOf('http://localhost:5173/'), 'http://localhost:5173');
  });
  test('returns null for malformed or opaque origins', () => {
    assert.equal(appOriginOf('not a url'), null);
    assert.equal(appOriginOf('/relative'), null);
    assert.equal(appOriginOf('file:///etc/passwd'), null);
    assert.equal(appOriginOf('data:text/html,hi'), null);
    assert.equal(appOriginOf('javascript:alert(1)'), null);
    assert.equal(appOriginOf(undefined), null);
    assert.equal(appOriginOf(42), null);
  });
});

describe('isAllowedNavigation', () => {
  const table = [
    ['https://kiln.example.com/', true],
    ['https://kiln.example.com/p/abc/files?tab=1', true],
    ['https://kiln.example.com/preview/xyz', true],
    ['https://kiln.example.com:443/', true],
    ['https://kiln.example.com:8443/', false],
    ['http://kiln.example.com/', false],
    ['https://evil.example.com/', false],
    ['https://kiln.example.com.evil.com/', false],
    ['https://user:pw@kiln.example.com/', false],
    ['https://kiln.example.com@evil.com/', false],
    ['javascript:alert(1)', false],
    ['file:///etc/passwd', false],
    ['data:text/html,<script>1</script>', false],
    ['about:blank', false],
    ['mailto:someone@example.com', false],
    ['not a url', false],
    ['/relative/path', false],
    ['', false],
    [undefined, false],
    [null, false],
  ];
  for (const [target, expected] of table) {
    test(`${JSON.stringify(target)} -> ${expected}`, () => {
      assert.equal(isAllowedNavigation(APP, target), expected);
    });
  }
  test('appOrigin given as a full URL is normalised', () => {
    assert.equal(isAllowedNavigation('https://kiln.example.com/some/page', 'https://kiln.example.com/x'), true);
  });
  test('malformed or opaque appOrigin allows nothing', () => {
    assert.equal(isAllowedNavigation('nope', 'https://kiln.example.com/'), false);
    assert.equal(isAllowedNavigation('file:///x', 'file:///x'), false);
    assert.equal(isAllowedNavigation(undefined, 'https://kiln.example.com/'), false);
  });
});

describe('externalUrlAction', () => {
  const table = [
    ['https://example.org/docs', 'open'],
    ['http://example.org/', 'open'],
    ['mailto:someone@example.com', 'open'],
    ['javascript:alert(1)', 'deny'],
    ['JavaScript:alert(1)', 'deny'],
    ['file:///etc/passwd', 'deny'],
    ['data:text/html,hi', 'deny'],
    ['blob:https://kiln.example.com/abc', 'deny'],
    ['ftp://example.org/x', 'deny'],
    ['kiln://invite/abc', 'deny'],
    ['custom-app://open', 'deny'],
    ['https://user:pw@example.org/', 'deny'],
    ['https://user@example.org/', 'deny'],
    ['not a url', 'deny'],
    ['', 'deny'],
    [undefined, 'deny'],
    [null, 'deny'],
    [{ href: 'https://example.org/' }, 'deny'],
  ];
  for (const [url, expected] of table) {
    test(`${JSON.stringify(url)} -> ${expected}`, () => {
      assert.equal(externalUrlAction(url), expected);
    });
  }
  test('length limit: 2048 allowed, 2049 denied', () => {
    const prefix = 'https://example.org/';
    const ok = prefix + 'a'.repeat(2048 - prefix.length);
    assert.equal(ok.length, 2048);
    assert.equal(externalUrlAction(ok), 'open');
    assert.equal(externalUrlAction(ok + 'a'), 'deny');
  });
});

describe('permissionDecision', () => {
  const allowed = ['clipboard-sanitized-write', 'notifications', 'fullscreen'];
  const denied = [
    'camera', 'media', 'microphone', 'geolocation', 'openExternal', 'midi', 'midiSysex',
    'hid', 'serial', 'usb', 'bluetooth', 'pointerLock', 'keyboardLock', 'clipboard-read',
    'display-capture', 'mediaKeySystem', 'idle-detection', 'window-management', 'something-new',
    '', undefined, null,
  ];
  for (const p of allowed) {
    test(`${p} from app origin -> true`, () => {
      assert.equal(permissionDecision(p, { requestingOrigin: APP, appOrigin: APP }), true);
    });
    test(`${p} from another origin -> false`, () => {
      assert.equal(permissionDecision(p, { requestingOrigin: 'https://evil.example.com', appOrigin: APP }), false);
      assert.equal(permissionDecision(p, { requestingOrigin: 'https://kiln.example.com:8443', appOrigin: APP }), false);
      assert.equal(permissionDecision(p, { requestingOrigin: 'http://kiln.example.com', appOrigin: APP }), false);
    });
    test(`${p} with no requesting origin -> false`, () => {
      assert.equal(permissionDecision(p, { appOrigin: APP }), false);
      assert.equal(permissionDecision(p, { requestingOrigin: 'file:///x', appOrigin: APP }), false);
    });
  }
  for (const p of denied) {
    test(`${JSON.stringify(p)} is denied even from app origin`, () => {
      assert.equal(permissionDecision(p, { requestingOrigin: APP, appOrigin: APP }), false);
    });
  }
  test('no appOrigin means nothing is granted', () => {
    assert.equal(permissionDecision('notifications', { requestingOrigin: APP }), false);
    assert.equal(permissionDecision('notifications', { requestingOrigin: APP, appOrigin: 'junk' }), false);
  });
});

describe('hardenWebContents', () => {
  function setup(shellImpl) {
    const contents = fakeContents();
    const shell = fakeShell(shellImpl);
    const logs = [];
    hardenWebContents(contents, { appOrigin: APP, shell, log: (...a) => logs.push(a) });
    return { contents, shell, logs };
  }

  test('setWindowOpenHandler always denies new windows', () => {
    const { contents, shell } = setup();
    for (const url of [
      'https://example.org/', 'https://kiln.example.com/p/1', 'javascript:alert(1)',
      'file:///etc/passwd', 'data:text/html,hi', 'nope', undefined,
    ]) {
      assert.deepEqual(contents.windowOpen({ url }), { action: 'deny' });
    }
    assert.deepEqual(contents.windowOpen(undefined), { action: 'deny' });
    assert.deepEqual(contents.windowOpen({}), { action: 'deny' });
    assert.deepEqual(shell.calls, ['https://example.org/', 'https://kiln.example.com/p/1']);
  });

  test('window open of http(s) opens in the browser, same origin included; dangerous URLs do not', () => {
    const { contents, shell } = setup();
    contents.windowOpen({ url: 'https://example.org/x' });
    contents.windowOpen({ url: 'https://kiln.example.com/preview/abc' });
    contents.windowOpen({ url: 'javascript:alert(1)' });
    contents.windowOpen({ url: 'file:///etc/passwd' });
    contents.windowOpen({ url: 'data:text/html,hi' });
    contents.windowOpen({ url: 'https://user:pw@example.org/' });
    assert.deepEqual(shell.calls, ['https://example.org/x', 'https://kiln.example.com/preview/abc']);
  });

  test('will-navigate: same origin is left alone', () => {
    const { contents, shell } = setup();
    const ev = navEvent();
    contents.emit('will-navigate', ev, 'https://kiln.example.com/p/9');
    assert.equal(ev.prevented, false);
    assert.deepEqual(shell.calls, []);
  });

  test('will-navigate: off-origin https is blocked and opened externally', () => {
    const { contents, shell } = setup();
    const ev = navEvent();
    contents.emit('will-navigate', ev, 'https://example.org/page');
    assert.equal(ev.prevented, true);
    assert.deepEqual(shell.calls, ['https://example.org/page']);
  });

  test('will-navigate: off-origin http is blocked and opened externally', () => {
    const { contents, shell } = setup();
    const ev = navEvent();
    contents.emit('will-navigate', ev, 'http://example.org/');
    assert.equal(ev.prevented, true);
    assert.deepEqual(shell.calls, ['http://example.org/']);
  });

  test('will-navigate: javascript:, file:, data: are blocked and never opened', () => {
    const { contents, shell } = setup();
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,<h1>x</h1>', 'kiln://open/p1']) {
      const ev = navEvent();
      contents.emit('will-navigate', ev, url);
      assert.equal(ev.prevented, true, url);
    }
    assert.deepEqual(shell.calls, []);
  });

  test('will-navigate: credentialed same-host URL is blocked', () => {
    const { contents, shell } = setup();
    const ev = navEvent();
    contents.emit('will-navigate', ev, 'https://user:pw@kiln.example.com/');
    assert.equal(ev.prevented, true);
    assert.deepEqual(shell.calls, []);
  });

  test('will-redirect: same policy as will-navigate', () => {
    const { contents, shell } = setup();
    const same = navEvent();
    contents.emit('will-redirect', same, 'https://kiln.example.com/login', false, true, 1, 2);
    assert.equal(same.prevented, false);

    const ext = navEvent();
    contents.emit('will-redirect', ext, 'https://example.org/', false, true, 1, 2);
    assert.equal(ext.prevented, true);

    const js = navEvent();
    contents.emit('will-redirect', js, 'javascript:alert(1)', false, true, 1, 2);
    assert.equal(js.prevented, true);

    assert.deepEqual(shell.calls, ['https://example.org/']);
  });

  test('will-frame-navigate: off-origin subframe is blocked but not handed to the browser', () => {
    const { contents, shell } = setup();
    const sub = { url: 'https://evil.example.com/ad', isMainFrame: false, preventDefault() { this.prevented = true; } };
    contents.emit('will-frame-navigate', sub);
    assert.equal(sub.prevented, true);

    const same = { url: 'https://kiln.example.com/preview/1', isMainFrame: false, preventDefault() { this.prevented = true; } };
    contents.emit('will-frame-navigate', same);
    assert.equal(same.prevented, undefined);
    assert.deepEqual(shell.calls, []);
  });

  test('will-frame-navigate ignores the main frame (will-navigate handles it)', () => {
    const { contents } = setup();
    const main = { url: 'https://evil.example.com/', isMainFrame: true, preventDefault() { this.prevented = true; } };
    contents.emit('will-frame-navigate', main);
    assert.equal(main.prevented, undefined);
  });

  describe('OAuth sign-in in the app window', () => {
    const callback = `${APP}/api/auth/oauth/github/callback`;
    const authorize = (redirect = callback) =>
      `https://github.com/login/oauth/authorize?client_id=abc&state=s&redirect_uri=${encodeURIComponent(redirect)}`;
    const redirect = (contents, url) => {
      const ev = navEvent();
      contents.emit('will-redirect', ev, url, false, true, 1, 2);
      return ev.prevented;
    };
    const navigate = (contents, url) => {
      const ev = navEvent();
      contents.emit('will-navigate', ev, url);
      return ev.prevented;
    };

    test('the authorize URL for our callback loads, and the provider pages follow until the flow returns', () => {
      const { contents, shell } = setup();
      assert.equal(navigate(contents, `${APP}/api/auth/oauth/github/start`), false);
      assert.equal(redirect(contents, authorize()), false);
      assert.equal(redirect(contents, 'https://github.com/login?return_to=%2Flogin%2Foauth'), false);
      assert.equal(navigate(contents, 'https://accounts.google.com/signin'), true, 'Google is not armed by GitHub');
      assert.equal(redirect(contents, callback + '?code=c&state=s'), false);
      assert.equal(redirect(contents, 'https://github.com/login'), true, 'the flow is over once the app is reached');
      assert.deepEqual(shell.calls, ['https://accounts.google.com/signin', 'https://github.com/login']);
    });

    test('a provider page alone, or an authorize URL for someone else, is blocked and opened in the browser', () => {
      const { contents, shell } = setup();
      assert.equal(navigate(contents, 'https://github.com/login'), true);
      assert.equal(redirect(contents, authorize('https://evil.example.com/callback')), true);
      assert.equal(redirect(contents, authorize('https://kiln.example.com.evil.com/callback')), true);
      assert.equal(redirect(contents, 'https://github.com/login'), true);
      assert.deepEqual(shell.calls, [
        'https://github.com/login',
        authorize('https://evil.example.com/callback'),
        authorize('https://kiln.example.com.evil.com/callback'),
        'https://github.com/login',
      ]);
    });

    test('provider pages need https and no credentials, even during the flow', () => {
      const { contents } = setup();
      assert.equal(redirect(contents, authorize()), false);
      assert.equal(redirect(contents, 'http://github.com/login'), true);
      assert.equal(redirect(contents, 'https://user:pw@github.com/login'), true);
      assert.equal(redirect(contents, 'https://github.com.evil.com/login'), true);
      assert.equal(redirect(contents, 'https://gist.github.com/x'), true);
    });

    test('the flow closes after 10 minutes', (t) => {
      const { contents } = setup();
      let now = 1_000_000;
      t.mock.method(Date, 'now', () => now);
      assert.equal(redirect(contents, authorize()), false);
      now += 9 * 60e3;
      assert.equal(redirect(contents, 'https://github.com/login'), false);
      now += 2 * 60e3;
      assert.equal(redirect(contents, 'https://github.com/login'), true);
    });

    test('provider subframes load only during the flow', () => {
      const { contents } = setup();
      const frame = (url) => ({ url, isMainFrame: false, preventDefault() { this.prevented = true; } });
      const before = frame('https://github.com/login/frame');
      contents.emit('will-frame-navigate', before);
      assert.equal(before.prevented, true);
      redirect(contents, authorize());
      const during = frame('https://github.com/login/frame');
      contents.emit('will-frame-navigate', during);
      assert.equal(during.prevented, undefined);
    });
  });

  test('will-attach-webview is always prevented', () => {
    const { contents } = setup();
    const ev = navEvent();
    contents.emit('will-attach-webview', ev, {}, {});
    assert.equal(ev.prevented, true);
  });

  test('a rejected or throwing openExternal is logged, not thrown, and the URL is not logged', async () => {
    const rejecting = setup(() => Promise.reject(new Error('no handler')));
    assert.doesNotThrow(() => rejecting.contents.windowOpen({ url: 'https://example.org/secret-token' }));
    const throwing = setup(() => { throw new Error('boom'); });
    const ev = navEvent();
    assert.doesNotThrow(() => throwing.contents.emit('will-navigate', ev, 'https://example.org/'));
    assert.equal(ev.prevented, true);
    assert.equal(throwing.logs.length, 1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(rejecting.logs.length, 1);
    assert.equal(JSON.stringify([rejecting.logs, throwing.logs]).includes('secret-token'), false);
  });

  test('invalid appOrigin fails closed at setup', () => {
    assert.throws(() => hardenWebContents(fakeContents(), { appOrigin: 'file:///x', shell: fakeShell() }), TypeError);
    assert.throws(() => hardenWebContents(fakeContents(), { appOrigin: undefined, shell: fakeShell() }), TypeError);
  });
});

describe('hardenSession', () => {
  function setup() {
    const session = fakeSession();
    hardenSession(session, { appOrigin: APP });
    return session;
  }

  test('permission request handler grants only allowed permissions from the app origin', () => {
    const session = setup();
    const ask = (permission, requestingUrl) => {
      let got;
      session.request({}, permission, (v) => { got = v; }, { requestingUrl });
      return got;
    };
    assert.equal(ask('notifications', `${APP}/p/1`), true);
    assert.equal(ask('clipboard-sanitized-write', APP + '/'), true);
    assert.equal(ask('fullscreen', APP + '/preview/x'), true);
    assert.equal(ask('camera', `${APP}/`), false);
    assert.equal(ask('microphone', `${APP}/`), false);
    assert.equal(ask('geolocation', `${APP}/`), false);
    assert.equal(ask('openExternal', `${APP}/`), false);
    assert.equal(ask('notifications', 'https://evil.example.com/'), false);
    assert.equal(ask('notifications', undefined), false);
  });

  test('permission request callback is always called, even with no details', () => {
    const session = setup();
    let got;
    session.request({}, 'camera', (v) => { got = v; });
    assert.equal(got, false);
    session.request({}, 'notifications', (v) => { got = v; });
    assert.equal(got, false);
  });

  test('permission check handler uses the requesting origin argument', () => {
    const session = setup();
    assert.equal(session.check({}, 'clipboard-sanitized-write', APP), true);
    assert.equal(session.check({}, 'notifications', APP), true);
    assert.equal(session.check({}, 'camera', APP), false);
    assert.equal(session.check(null, 'notifications', 'https://evil.example.com'), false);
    assert.equal(session.check({}, 'notifications', undefined), false);
  });

  test('device permission handler denies hid, serial and usb', () => {
    const session = setup();
    for (const deviceType of ['hid', 'serial', 'usb']) {
      assert.equal(session.device({ deviceType, origin: APP }), false);
    }
  });

  test('works on an Electron version without setDevicePermissionHandler', () => {
    const session = fakeSession();
    delete session.setDevicePermissionHandler;
    assert.doesNotThrow(() => hardenSession(session, { appOrigin: APP }));
    assert.equal(typeof session.request, 'function');
  });

  test('invalid appOrigin fails closed at setup', () => {
    assert.throws(() => hardenSession(fakeSession(), { appOrigin: 'javascript:1' }), TypeError);
  });
});

describe('engineCorsHeaders', () => {
  const LOCAL = 'http://127.0.0.1:5000', ENGINE = 'http://127.0.0.1:6123';
  const ICON = `${ENGINE}/stable-abc/vscode-remote-resource?path=%2Fx%2Ficon.svg&tkn=ff`;
  const opts = { appOrigin: LOCAL, engineOrigin: ENGINE };

  test("the engine's answers name Kiln's page origin, never *", () => {
    const h = engineCorsHeaders(ICON, { 'Content-Type': ['image/svg+xml'] }, opts);
    assert.deepEqual(h, { 'Content-Type': ['image/svg+xml'], 'Access-Control-Allow-Origin': [LOCAL] });
  });

  test('an Access-Control-Allow-Origin the engine sent itself, in any case, is replaced', () => {
    const h = engineCorsHeaders(ICON, { 'access-control-allow-origin': ['*'], 'ACCESS-CONTROL-ALLOW-ORIGIN': ['x'] }, opts);
    assert.deepEqual(h, { 'Access-Control-Allow-Origin': [LOCAL] });
  });

  test('other ports, hosts and Kiln\'s own server are left alone', () => {
    assert.equal(engineCorsHeaders(`${LOCAL}/api/me`, {}, opts), null);
    assert.equal(engineCorsHeaders('http://127.0.0.1:6124/x', {}, opts), null);
    assert.equal(engineCorsHeaders('http://localhost:6123/x', {}, opts), null);
    assert.equal(engineCorsHeaders('https://127.0.0.1:6123/x', {}, opts), null);
    assert.equal(engineCorsHeaders('http://u:p@127.0.0.1:6123/x', {}, opts), null);
    assert.equal(engineCorsHeaders('not a url', {}, opts), null);
  });

  test('nothing changes while the engine is not running, or with a bad app origin', () => {
    assert.equal(engineCorsHeaders(ICON, {}, { appOrigin: LOCAL, engineOrigin: null }), null);
    assert.equal(engineCorsHeaders(ICON, {}, { appOrigin: 'file:///x', engineOrigin: ENGINE }), null);
    assert.equal(engineCorsHeaders(ICON, {}, { appOrigin: ENGINE, engineOrigin: ENGINE }), null);
    assert.equal(engineCorsHeaders(ICON, {}, { appOrigin: LOCAL, engineOrigin: 'http://10.0.0.2:6123' }), null);
  });

  test('hardenSession adds it on 127.0.0.1 answers, asks for the engine origin each time, and always calls back', () => {
    const session = fakeSession();
    let engine = null;
    session.webRequest = { onHeadersReceived(filter, fn) { session.headersFilter = filter; session.headers = fn; } };
    hardenSession(session, { appOrigin: LOCAL, engineOrigin: () => engine });
    assert.deepEqual(session.headersFilter, { urls: ['http://127.0.0.1/*', 'http://127.0.0.1:*/*'] }, 'any port: the engine gets a random one');
    const answer = (url) => { let got; session.headers({ url, responseHeaders: {} }, (v) => { got = v; }); return got; };
    assert.deepEqual(answer(ICON), {}); // engine not started yet
    engine = ENGINE;
    assert.deepEqual(answer(ICON), { responseHeaders: { 'Access-Control-Allow-Origin': [LOCAL] } });
    assert.deepEqual(answer(`${LOCAL}/`), {});
    const s2 = fakeSession();
    s2.webRequest = { onHeadersReceived(_f, fn) { s2.headers = fn; } };
    hardenSession(s2, { appOrigin: LOCAL, engineOrigin: () => { throw new Error('boom'); } });
    let got; s2.headers({ url: ICON }, (v) => { got = v; });
    assert.deepEqual(got, {});
  });

  test('hardenSession falls back to the port-less pattern if Electron refuses the pair, and still sets the permission handlers', () => {
    const session = fakeSession();
    const filters = [];
    session.webRequest = { onHeadersReceived(filter, fn) { if (filter.urls.some((u) => u.includes(':*'))) throw new TypeError('Invalid url pattern'); filters.push(filter); session.headers = fn; } };
    hardenSession(session, { appOrigin: LOCAL, engineOrigin: () => ENGINE });
    assert.deepEqual(filters, [{ urls: ['http://127.0.0.1/*'] }]);
    let got; session.headers({ url: ICON, responseHeaders: {} }, (v) => { got = v; });
    assert.deepEqual(got, { responseHeaders: { 'Access-Control-Allow-Origin': [LOCAL] } });
    assert.equal(session.check(null, 'notifications', LOCAL), true);
  });
});

describe('preload.cjs', () => {
  const src = readFileSync(join(here, '..', 'preload.cjs'), 'utf8');

  function loadPreload({ platform = 'linux' } = {}) {
    const exposed = {};
    const requested = [];
    const ipc = { invokes: [], sends: [], listeners: {}, removed: [] };
    const electron = {
      contextBridge: {
        exposeInMainWorld(name, api) { exposed[name] = api; },
      },
      ipcRenderer: {
        invoke(channel, ...args) { ipc.invokes.push([channel, args]); return Promise.resolve('1.2.3'); },
        send(channel, ...args) { ipc.sends.push([channel, args]); },
        on(channel, fn) { (ipc.listeners[channel] ??= []).push(fn); },
        removeListener(channel, fn) { ipc.removed.push([channel, fn]); ipc.listeners[channel] = (ipc.listeners[channel] ?? []).filter((f) => f !== fn); },
      },
    };
    const fakeRequire = (id) => { requested.push(id); if (id !== 'electron') throw new Error(`unexpected require ${id}`); return electron; };
    vm.runInNewContext(src, { require: fakeRequire, process: { platform } }, { filename: 'preload.cjs' });
    return { api: exposed.kilnDesktop, exposed, ipc, requested };
  }

  test('requires only electron', () => {
    const { requested } = loadPreload();
    assert.deepEqual(requested, ['electron']);
  });

  test('exposes exactly the documented keys under window.kilnDesktop and nothing else', () => {
    const { exposed, api } = loadPreload();
    assert.deepEqual(Object.keys(exposed), ['kilnDesktop']);
    assert.deepEqual(Object.keys(api).sort(), ['chooseFolder', 'isDesktop', 'localSecret', 'onDeepLink', 'onExtensionLink', 'onOpenPath', 'openServerPicker', 'openSignIn', 'platform', 'saveSignIn', 'secrets', 'signInStatus', 'version']);
  });

  test('values have the expected types and never expose ipcRenderer or a channel bridge', () => {
    const { api, ipc } = loadPreload({ platform: 'darwin' });
    assert.equal(api.isDesktop, true);
    assert.equal(api.platform, 'darwin');
    assert.equal(typeof api.version, 'function');
    assert.equal(typeof api.openServerPicker, 'function');
    assert.equal(typeof api.onDeepLink, 'function');
    for (const key of Object.keys(api)) {
      assert.notEqual(api[key], ipc, key);
    }
  });

  test('version invokes kiln:version only', async () => {
    const { api, ipc } = loadPreload();
    assert.equal(await api.version(), '1.2.3');
    assert.deepEqual(ipc.invokes, [['kiln:version', []]]);
  });

  test('openServerPicker sends kiln:open-picker only', () => {
    const { api, ipc } = loadPreload();
    api.openServerPicker();
    assert.deepEqual(ipc.sends, [['kiln:open-picker', []]]);
  });

  test('onOpenPath delivers only { folder, file, line } with the right types', () => {
    const { api, ipc } = loadPreload();
    const got = [];
    api.onOpenPath((req) => got.push(req));
    const [listener] = ipc.listeners['kiln:open-path'];
    listener({}, { folder: '/home/me/p', file: null, line: null });
    listener({}, { folder: '/home/me/p', file: 'src/a.py', line: 12 });
    // Rejected: not an object, empty folder, bad file or line
    listener({}, null);
    listener({}, { folder: '', file: null, line: null });
    listener({}, { folder: '/home/me/p', file: 3, line: null });
    listener({}, { folder: '/home/me/p', file: null, line: 0 });
    listener({}, { folder: '/home/me/p', file: null, line: '12' });
    assert.deepEqual(got, [
      { folder: '/home/me/p', file: null, line: null },
      { folder: '/home/me/p', file: 'src/a.py', line: 12 },
    ]);
    assert.throws(() => api.onOpenPath('nope'), { name: 'TypeError' });
  });

  test('onDeepLink delivers only valid string routes', () => {
    const { api, ipc } = loadPreload();
    const got = [];
    api.onDeepLink((route) => got.push(route));
    const [listener] = ipc.listeners['kiln:deeplink'];
    const token = 'A'.repeat(16);
    const projectId = 'p_' + 'b'.repeat(12);
    const longToken = 'a-_'.repeat(42) + 'aa'; // 128 chars, the maximum
    listener({ sender: 'x' }, `#invite=${token}`);
    listener({}, `#open=${projectId}`);
    listener({}, `#invite=${longToken}`);
    // Rejected: wrong shapes, bad lengths, paths, full kiln:// URLs, non-strings
    listener({}, `#invite=${'A'.repeat(15)}`);
    listener({}, `#invite=${'A'.repeat(129)}`);
    listener({}, `#invite=${'A'.repeat(16)}!`);
    listener({}, `#invite=${'A'.repeat(16)}&x=1`);
    listener({}, `#open=p_${'b'.repeat(11)}`);
    listener({}, `#open=p_${'b'.repeat(13)}`);
    listener({}, `#open=q_${'b'.repeat(12)}`);
    listener({}, `#open=${projectId}\n`);
    listener({}, ` #open=${projectId}`);
    listener({}, `#open=${projectId}#x`);
    listener({}, '#');
    listener({}, '#/p/abc');
    listener({}, `/p/${projectId}`);
    listener({}, `kiln://open/${projectId}`);
    listener({}, `https://evil.example.com/#open=${projectId}`);
    listener({}, '//evil.example.com/x');
    listener({}, [`#open=${projectId}`]);
    listener({}, { route: `#open=${projectId}` });
    listener({}, 42);
    listener({}, undefined);
    listener({}, null);
    assert.deepEqual(got, [`#invite=${token}`, `#open=${projectId}`, `#invite=${longToken}`]);
  });

  test('onDeepLink returns an unsubscribe that removes the listener', () => {
    const { api, ipc } = loadPreload();
    const got = [];
    const off = api.onDeepLink((route) => got.push(route));
    const [listener] = ipc.listeners['kiln:deeplink'];
    assert.equal(typeof off, 'function');
    off();
    assert.deepEqual(ipc.removed, [['kiln:deeplink', listener]]);
    assert.deepEqual(ipc.listeners['kiln:deeplink'], []);
  });

  test('onDeepLink rejects a non-function', () => {
    const { api } = loadPreload();
    assert.throws(() => api.onDeepLink('/p/1'), { name: 'TypeError' });
  });
});
