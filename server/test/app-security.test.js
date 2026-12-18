// App-level security: revoked sessions end their live sockets, the SPA refuses to be framed, and static files stay inside dist/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { boot, makeUser, makeProject, wsClient } from './helpers.js';
import { connectY } from './yclient.js';

const SWEEP = { sessionSweepMs: 50 };
const closed = (ws, ms = 3000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('socket stayed open')), ms);
  ws.once('close', (code) => { clearTimeout(t); resolve(code); });
});
const signup = (api, email, password = 'correct horse battery') => api('POST', '/api/auth/signup', { email, name: 'Sess User', password });

test('a logged-out session loses its open /ws connection', async () => {
  const t = await boot(SWEEP);
  try {
    const u = makeUser(t.ctx.db, 'Rae Revoke');
    const c = wsClient(t.port, u.token);
    await c.opened;
    assert.equal((await t.api('POST', '/api/auth/logout', {}, u.token)).status, 200);
    await closed(c.ws);
  } finally { await t.close(); }
});

test('a logged-out session loses its open Yjs connection too (project files stop flowing)', async () => {
  const t = await boot(SWEEP);
  try {
    const u = makeUser(t.ctx.db, 'Yan Yjs');
    const pid = makeProject(t.ctx.db, u.user.id);
    const y = connectY(t.port, u.token, `project:${pid}`);
    await y.synced;
    await t.api('POST', '/api/auth/logout', {}, u.token);
    await closed(y.ws);
  } finally { await t.close(); }
});

test('a password change ends the other sessions\' sockets and leaves the session that changed it connected', async () => {
  const t = await boot(SWEEP);
  try {
    const me = (await signup(t.api, 'pw.change@test.dev')).data;
    const other = (await t.api('POST', '/api/auth/login', { email: 'pw.change@test.dev', password: 'correct horse battery' })).data;
    const attacker = wsClient(t.port, other.token);
    const owner = wsClient(t.port, me.token);
    await Promise.all([attacker.opened, owner.opened]);
    const r = await t.api('POST', '/api/auth/password', { current: 'correct horse battery', next: 'another long password' }, me.token);
    assert.equal(r.status, 200);
    await closed(attacker.ws);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(owner.ws.readyState, WebSocket.OPEN, 'the session that changed the password stays connected');
    owner.close();
  } finally { await t.close(); }
});

test('the SPA cannot be framed by another site, and static paths cannot leave dist/', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'kiln-spa-'));
  const dist = join(root, 'dist');
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), '<!doctype html><p>app</p>');
  writeFileSync(join(root, 'secret.txt'), 'outside-dist');
  const app = await boot({ ...SWEEP, distDir: dist });
  t.after(() => app.close());
  const page = await fetch(app.base + '/');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(page.headers.get('content-security-policy'), "frame-ancestors 'self'");
  for (const p of ['/..%2fsecret.txt', '/%2e%2e/secret.txt', '/..%5csecret.txt']) {
    const r = await fetch(app.base + p);
    assert.ok(!(await r.text()).includes('outside-dist'), p);
  }
});
