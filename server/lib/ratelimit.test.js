import test from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter } from './ratelimit.js';
test('allows max per window, then blocks, then recovers', async () => {
  const l = createLimiter({ windowMs: 50, max: 2 });
  assert.ok(l.take('a')); assert.ok(l.take('a')); assert.equal(l.take('a'), false);
  assert.ok(l.take('b'));
  assert.ok(l.retryAfter('a') > 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(l.take('a')); l.close();
});
test('bounded keys', () => { const l = createLimiter({ windowMs: 1000, max: 1, maxKeys: 2 }); l.take('a'); l.take('b'); l.take('c'); assert.ok(l.take('a')); l.close(); });
