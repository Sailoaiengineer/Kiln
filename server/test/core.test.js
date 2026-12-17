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
