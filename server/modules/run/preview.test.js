import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';
import vm from 'node:vm';
import { initPreview, previewHook } from './preview.js';

const CSP = "sandbox allow-scripts allow-forms allow-modals; default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src 'self'";
const SECURITY = { 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
const FILES = new Map([
  ['index.html', '<html><head></head><body>hi</body></html>'],
  ['app.js', 'console.log("app")'],
  ['style.css', 'body{color:red}'],
  ['data.json', '{"a":1}'],
  ['notes.md', '# notes'],
  ['icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
]);

async function setup(t, files = FILES) {
  const app = await boot();
  t.after(() => app.close());
  initPreview(app.ctx); // normally called from the run module's init; boot() has already run the module inits
  app.ctx.services.sync = { getProjectFiles: async () => files };
  const db = app.ctx.db;
  const owner = makeUser(db, 'Owner');
  const editor = makeUser(db, 'Editor');
  const viewer = makeUser(db, 'Viewer');
  const outsider = makeUser(db, 'Outsider');
  const pid = makeProject(db, owner.user.id);
  addMember(db, pid, editor.user.id, 'Editor');
  addMember(db, pid, viewer.user.id, 'Viewer');
  const mint = async (who = owner) => {
    const r = await app.api('POST', `/api/preview/${pid}`, {}, who.token);
    assert.equal(r.status, 200);
    return r.data.url;
  };
  const get = (path) => fetch(app.base + path, { redirect: 'manual' });
  return { app, db, pid, owner, editor, viewer, outsider, mint, get };
}

const assertSecure = (r) => {
  for (const [k, v] of Object.entries(SECURITY)) assert.equal(r.headers.get(k), v, k);
};

test('capability creation: any member gets a URL, outsiders and anonymous callers do not', async (t) => {
  const s = await setup(t);
  for (const who of [s.owner, s.editor, s.viewer]) {
    const r = await s.app.api('POST', `/api/preview/${s.pid}`, {}, who.token);
    assert.equal(r.status, 200);
    assert.match(r.data.url, /^\/preview\/[A-Za-z0-9_-]{22}\/$/); // 128-bit base64url id
  }
  assert.equal((await s.app.api('POST', `/api/preview/${s.pid}`, {}, s.outsider.token)).status, 404);
  assert.equal((await s.app.api('POST', `/api/preview/${s.pid}`, {})).status, 401);
});

test('index.html is served with the console hook injected after <head> and all security headers', async (t) => {
  const s = await setup(t);
  const url = await s.mint();
  const r = await s.get(url);
  const text = await r.text();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'text/html; charset=utf-8');
  assertSecure(r); // proves /preview/ reaches the router, not the static SPA fallback
  assert.ok(text.includes('<head><script>') && text.includes('kilnPreview:true'));
  assert.equal(text.replace(/<script>[\s\S]*?<\/script>/, '').replace(/<script type="importmap">[\s\S]*?<\/script>/, ''), FILES.get('index.html'));
});

test('a capability URL without the trailing slash redirects to it', async (t) => {
  const s = await setup(t);
  const url = await s.mint();
  const r = await s.get(url.slice(0, -1));
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), url);
  assertSecure(r);
});

test('MIME types for css, js, json, md, svg and unknown extensions', async (t) => {
  const s = await setup(t);
  const url = await s.mint();
  const cases = [
    ['style.css', 'text/css; charset=utf-8'],
    ['app.js', 'text/javascript; charset=utf-8'],
    ['data.json', 'application/json; charset=utf-8'],
    ['notes.md', 'text/plain; charset=utf-8'],
    ['icon.svg', 'image/svg+xml; charset=utf-8'],
  ];
  for (const [file, type] of cases) {
    const r = await s.get(url + file);
    assert.equal(r.status, 200, file);
    assert.equal(r.headers.get('content-type'), type, file);
    assertSecure(r);
    assert.equal(await r.text(), FILES.get(file));
  }
});

test('missing files get a styled 404 that escapes the requested path', async (t) => {
  const s = await setup(t);
  const url = await s.mint();
  const r = await s.get(url + '%3Cimg%20src=x%3E.js');
  const text = await r.text();
  assert.equal(r.status, 404);
  assert.equal(r.headers.get('content-type'), 'text/html; charset=utf-8');
  assertSecure(r);
  assert.ok(!text.includes('<img src=x>'));
  assert.ok(text.includes('&lt;img src=x&gt;.js'));
});

test('traversal attempts are rejected and never return file contents', async (t) => {
  const s = await setup(t);
  const url = await s.mint();
  for (const p of ['..%2F..%2Fpackage.json', '%2e%2e%2findex.html', '..%5C..%5Cpackage.json']) {
    const r = await s.get(url + p);
    assert.equal(r.status, 400, p);
    assertSecure(r);
  }
  // The URL parser folds a literal %2e%2e segment, so this lands on another path: no capability, no file.
  const folded = await s.get(url + '%2e%2e/index.html');
  assert.equal(folded.status, 404);
  assert.ok(!(await folded.text()).includes('hi</body>'));
});

test('unknown and expired capabilities return 404, and expiry is one hour', async (t) => {
  const s = await setup(t);
  assert.equal((await s.get('/preview/AAAAAAAAAAAAAAAAAAAAAA/')).status, 404);
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  const url = await s.mint();
  clock += 59 * 60 * 1000;
  assert.equal((await s.get(url)).status, 200);
  clock += 2 * 60 * 1000;
  const expired = await s.get(url);
  assert.equal(expired.status, 404);
  assertSecure(expired);
});

test('a removed member loses access through an existing capability', async (t) => {
  const s = await setup(t);
  const url = await s.mint(s.editor);
  assert.equal((await s.get(url)).status, 200);
  s.db.prepare('DELETE FROM members WHERE project_id = ? AND user_id = ?').run(s.pid, s.editor.user.id);
  assert.equal((await s.get(url)).status, 404);
});

test('a project without index.html lists its HTML files; with none, says so', async (t) => {
  const s = await setup(t, new Map([['about.html', '<p>a</p>'], ['app.js', '1'], ['x/team.htm', '<p>t</p>']]));
  let url = await s.mint();
  let r = await s.get(url);
  let text = await r.text();
  assert.equal(r.status, 200);
  assertSecure(r);
  assert.ok(text.includes('href="about.html"') && text.includes('href="x/team.htm"'));
  assert.ok(!text.includes('app.js'));

  s.app.ctx.services.sync = { getProjectFiles: async () => new Map([['app.js', '1']]) };
  url = await s.mint();
  text = await (await s.get(url)).text();
  assert.ok(text.includes('no HTML or Reel files yet'));
});

test('a .reel page compiles on request, and a folder without index.html serves its index.reel', async (t) => {
  const reel = '<reel title="Reel home" look="none">\n  <section>\n    <p>Hello from Reel</p>\n  </section>\n</reel>\n';
  const s = await setup(t, new Map([['site/index.reel', reel], ['index.reel', reel]]));
  const url = await s.mint();
  for (const path of ['', 'site/', 'site/index.reel']) {
    const r = await s.get(url + path);
    const text = await r.text();
    assert.equal(r.status, 200, path);
    assertSecure(r);
    assert.ok(text.includes('<title>Reel home</title>') && text.includes("from 'reel/runtime'"), path);
    assert.ok(text.includes('<head><script>'), 'hook injected');
  }
});

test('a Reel compile error is a readable page with the file and line, and its text is escaped', async (t) => {
  const s = await setup(t, new Map([['index.reel', '<reel title="Bad" bg="auto">\n  <section>\n    <p>Hi</p>\n  </section>\n</reel>\n']]));
  const url = await s.mint();
  const r = await s.get(url + 'index.reel');
  const text = await r.text();
  assert.equal(r.status, 200);
  assertSecure(r);
  assert.match(text, /Reel error in index\.reel, line \d+/);
  assert.ok(text.includes('&lt;reel&gt;'), 'message is escaped');
  assert.ok(!/<reel>/.test(text.replace(/<script[\s\S]*?<\/script>/g, '')), 'no raw tag from the message');
});

test('root-relative URLs in a Reel page resolve under public/ inside the preview; a missing one is a 404 there', async (t) => {
  const reel = '<reel title="Img" look="none" description="d" bg="#000000">\n  <section>\n    <image src="/photo.jpg" alt="A photo" />\n  </section>\n</reel>\n';
  const s = await setup(t, new Map([['index.reel', reel], ['public/ok.txt', 'hi']]));
  const url = await s.mint();
  const text = await (await s.get(url + 'index.reel')).text();
  assert.ok(text.includes('src="./public/photo.jpg"'), text.slice(0, 300));
  assert.ok(!text.includes('src="/photo.jpg"'));
  const missing = await s.get(url + 'public/photo.jpg');
  assert.equal(missing.status, 404);
  assertSecure(missing);
  assert.equal((await s.get(url + 'public/ok.txt')).status, 200);
});

test('the Reel runtime is served under the capability with CORS and caching; nothing else under __reel/', async (t) => {
  const s = await setup(t);
  const url = await s.mint();
  for (const file of ['__reel/runtime.js', '__reel/looks/house.js']) {
    const r = await s.get(url + file);
    const body = Buffer.from(await r.arrayBuffer());
    assert.equal(r.status, 200, file);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    assert.equal(r.headers.get('cache-control'), 'public, max-age=3600');
    assert.equal(r.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.ok(body.length > 1000, file);
  }
  assert.equal((await s.get(url + '__reel/nope.js')).status, 404);
  assert.equal((await s.get(url + 'app.js')).headers.get('access-control-allow-origin'), null);
});

test('pages import reel/runtime and reel/looks/house.css through one import map that points at the capability', async (t) => {
  const s = await setup(t, new Map([['index.html', '<html><head></head><body></body></html>']]));
  const url = await s.mint();
  const text = await (await s.get(url)).text();
  const map = JSON.parse(/<script type="importmap">([\s\S]*?)<\/script>/.exec(text)[1]);
  const base = url + '__reel/';
  assert.equal(map.imports['reel/runtime'], base + 'runtime.js');
  assert.equal(map.imports['reel/looks/house.css'], base + 'looks/house.js');
});

test('a failing file load returns a styled 500 with the security headers', async (t) => {
  const s = await setup(t);
  s.app.ctx.services.sync = { getProjectFiles: async () => { throw new Error('boom'); } };
  const url = await s.mint();
  const r = await s.get(url);
  assert.equal(r.status, 500);
  assertSecure(r);
  assert.ok(!(await r.text()).includes('boom'));
});

test('a logged-out or password-changed session loses its preview capabilities at once', async (t) => {
  const s = await setup(t);
  const url = await s.mint(s.editor);
  assert.equal((await s.get(url)).status, 200);
  assert.equal((await s.app.api('POST', '/api/auth/logout', {}, s.editor.token)).status, 200);
  const after = await s.get(url);
  assert.equal(after.status, 404, 'a capability minted by a revoked session must not keep serving files');
  assertSecure(after);
});

test('capability minting is limited to 30 per user per minute', async (t) => {
  const s = await setup(t);
  for (let i = 0; i < 30; i++) assert.equal((await s.app.api('POST', `/api/preview/${s.pid}`, {}, s.owner.token)).status, 200, `mint ${i}`);
  assert.equal((await s.app.api('POST', `/api/preview/${s.pid}`, {}, s.owner.token)).status, 429);
  // The limit is per user: another member can still mint.
  assert.equal((await s.app.api('POST', `/api/preview/${s.pid}`, {}, s.editor.token)).status, 200);
});

// Runs the exact injected hook source in a vm context. `top` = opened top-level (the hook must do nothing).
function runHook({ top = false, fetch } = {}) {
  const posted = []; // JSON round trip: values built inside the vm context have another realm's prototypes
  const parentWin = { postMessage: (m, origin) => posted.push([JSON.parse(JSON.stringify(m)), origin]) };
  const handlers = {};
  class FakeXHR {
    constructor() { this.status = 0; this.h = {}; }
    open(method, url) { this.method = method; this.url = url; }
    send() {}
    addEventListener(type, fn) { (this.h[type] ??= []).push(fn); }
    finish(type, status) { this.status = status; for (const fn of this.h[type] ?? []) fn(); }
  }
  const ctx = {
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {}, table() {} },
    addEventListener: (type, fn) => { (handlers[type] ??= []).push(fn); },
    fetch,
    XMLHttpRequest: FakeXHR,
    parent: parentWin,
  };
  ctx.window = ctx;
  if (top) ctx.parent = ctx;
  vm.createContext(ctx);
  vm.runInContext(`(${previewHook})()`, ctx);
  const msgs = () => posted.map(([m]) => m);
  const fire = (type, ev) => (handlers[type] ?? []).forEach((fn) => fn(ev));
  return { ctx, posted, msgs, fire, parentWin, handlers, FakeXHR };
}

test('hook is inert when the page is opened top-level', () => {
  const h = runHook({ top: true });
  h.ctx.console.log('x');
  h.fire('message', { source: h.ctx, data: { kilnPreviewEval: true, code: '1' } });
  assert.deepEqual(h.posted, []);
  assert.deepEqual(h.handlers, {});
});

test('hook forwards console levels, objects as pretty JSON and tables flagged as json', () => {
  const h = runHook();
  h.ctx.console.log('hi');
  h.ctx.console.debug('dbg');
  h.ctx.console.log({ a: 1 });
  h.ctx.console.table([{ a: 1 }]);
  h.ctx.console.error(vm.runInContext('new Error("boom")', h.ctx));
  const [hi, dbg, obj, table, err] = h.msgs();
  assert.deepEqual([hi.level, hi.args, hi.json], ['log', ['hi'], false]);
  assert.deepEqual([dbg.level, dbg.args], ['debug', ['dbg']]);
  assert.deepEqual([obj.args, obj.json], [['{\n  "a": 1\n}'], true]);
  assert.equal(table.level, 'table');
  assert.equal(table.json, true);
  assert.match(table.args[0], /"a": 1/);
  assert.equal(err.level, 'error');
  assert.match(err.args[0], /^Error: boom/);
  assert.ok(h.posted.every(([, origin]) => origin === '*'));
});

test('eval input is accepted only from the parent window and returns the result', () => {
  const h = runHook();
  h.fire('message', { source: h.parentWin, data: { kilnPreviewEval: true, code: '1 + 2' } });
  assert.deepEqual(h.posted.at(-1)[0], { kilnPreview: true, level: 'result', json: false, repl: true, args: ['3'] });
  h.fire('message', { source: h.parentWin, data: { kilnPreviewEval: true, code: '({ a: 1 })' } });
  assert.equal(h.posted.at(-1)[0].json, true);
});

test('eval messages from any other source are ignored and never run', () => {
  const h = runHook();
  const before = h.posted.length;
  h.fire('message', { source: {}, data: { kilnPreviewEval: true, code: 'globalThis.leaked = 1' } });
  h.fire('message', { source: h.ctx, data: { kilnPreviewEval: true, code: 'globalThis.leaked = 2' } });
  assert.equal(h.ctx.leaked, undefined);
  assert.equal(h.posted.length, before);
});

test('bad eval input is ignored and a throwing expression is reported as an error', () => {
  const h = runHook();
  h.fire('message', { source: h.parentWin, data: { kilnPreviewEval: true, code: 5 } });
  h.fire('message', { source: h.parentWin, data: 'not an object' });
  assert.equal(h.posted.length, 0);
  h.fire('message', { source: h.parentWin, data: { kilnPreviewEval: true, code: 'missingName.x' } });
  assert.equal(h.posted.at(-1)[0].level, 'error');
  assert.match(h.posted.at(-1)[0].args[0], /ReferenceError/);
});

test('uncaught errors and unhandled rejections are forwarded as errors', () => {
  const h = runHook();
  h.fire('error', { error: vm.runInContext('new Error("uncaught")', h.ctx) });
  h.fire('unhandledrejection', { reason: 'nope' });
  assert.deepEqual(h.msgs().map((m) => m.level), ['error', 'error']);
  assert.match(h.posted[0][0].args[0], /uncaught/);
  assert.deepEqual(h.posted[1][0].args, ['nope']);
});

test('fetch: non-2xx and network failures are logged, and the caller still gets the outcome', async () => {
  const bad = { ok: false, status: 404 };
  const h = runHook({ fetch: (input) => ((input.url ?? input) === '/down' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(bad)) });
  const res = await h.ctx.fetch('/missing');
  assert.equal(res, bad);
  await assert.rejects(h.ctx.fetch({ url: '/down' }), TypeError);
  const ok = runHook({ fetch: () => Promise.resolve({ ok: true, status: 200 }) });
  await ok.ctx.fetch('/fine');
  assert.deepEqual(h.posted.map(([m]) => m), [
    { kilnPreview: true, level: 'error', json: false, repl: false, args: ['fetch /missing failed: 404'] },
    { kilnPreview: true, level: 'error', json: false, repl: false, args: ['fetch /down failed: Failed to fetch'] },
  ]);
  assert.deepEqual(ok.posted, []);
});

test('XHR: non-2xx and network failures are logged, successful requests are not', () => {
  const h = runHook();
  const x = new h.ctx.XMLHttpRequest();
  x.open('GET', '/api/x');
  x.send();
  x.finish('loadend', 500);
  const y = new h.ctx.XMLHttpRequest();
  y.open('POST', '/api/y');
  y.send();
  y.finish('error', 0);
  y.finish('loadend', 0);
  const z = new h.ctx.XMLHttpRequest();
  z.open('GET', '/ok');
  z.send();
  z.finish('loadend', 200);
  assert.deepEqual(h.posted.map(([m]) => m.args[0]), ['XHR GET /api/x failed: 500', 'XHR POST /api/y failed: network error']);
});
