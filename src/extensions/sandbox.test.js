import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSrcdoc } from './sandbox.js';

test('only the frame\'s own script may run: a fresh nonce each time, no inline scripts, no network', () => {
  const doc = buildSrcdoc();
  const csp = /content="([^"]+)"/.exec(doc)[1];
  const nonce = /script-src 'nonce-([^']+)'/.exec(csp)[1];
  assert.ok(doc.includes(`<script nonce="${nonce}">`));
  assert.doesNotMatch(/script-src[^;]*/.exec(csp)[0], /unsafe-inline/);
  assert.match(csp, /default-src 'none'.*connect-src 'none'.*form-action 'none'/);
  assert.notEqual(buildSrcdoc(), doc);
});
