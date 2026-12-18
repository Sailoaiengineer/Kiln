import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, wsClient } from './helpers.js';
import { requireRole } from '../lib/access.js';

test('health, auth gate, ws auth and role checks', async () => {
  const t = await boot();
  try {
    assert.equal((await t.api('GET', '/api/health')).data.ok, true);
    const { user, token } = makeUser(t.ctx.db);
    const p = makeProject(t.ctx.db, user.id);
    assert.equal(requireRole(t.ctx.db, p, user.id, 'Admin'), 'Owner');
    assert.throws(() => requireRole(t.ctx.db, p, 'nobody'), { status: 404 });
    t.ctx.hub.on('echo.', (_c, m) => ({ back: m.v }));
    const c = wsClient(t.port, token); await c.opened;
    assert.equal((await c.request({ t: 'echo.x', v: 7 })).back, 7);
    c.close();
  } finally { await t.close(); }
});

test('a malformed request target gets 400 instead of crashing the server', async () => {
  const net = await import('node:net');
  const t = await boot();
  try {
    const raw = (req) => new Promise((r) => { const s = net.connect(t.port, '127.0.0.1', () => s.write(req)); let got = ''; s.on('data', (d) => { got += d; }); s.on('close', () => r(got)); s.on('error', () => r(got)); setTimeout(() => s.destroy(), 500); });
    assert.match(await raw('GET //[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'), /^HTTP\/1\.1 400/);
    assert.match(await raw('GET http://[ HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'), /^HTTP\/1\.1 400/);
    assert.equal((await t.api('GET', '/api/health')).status, 200);
  } finally { await t.close(); }
});
