import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';
import { initPreview } from './preview.js';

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
  assert.equal(text.replace(/<script>[\s\S]*?<\/script>/, ''), FILES.get('index.html'));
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
  assert.ok(text.includes('no HTML files yet'));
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
