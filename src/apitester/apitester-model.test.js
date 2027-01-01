import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHeaders, headersText, prettyBody, sizeText, statusKind, withJsonType } from './apitester-model.js';

test('headers: one per line, comments and blanks skipped, a line with no colon is refused', () => {
  assert.deepEqual(parseHeaders('Accept: application/json\n\n# off: x\nAuthorization: Bearer a:b'), [['Accept', 'application/json'], ['Authorization', 'Bearer a:b']]);
  assert.throws(() => parseHeaders('Accept application/json'), /line 1/);
  assert.equal(headersText([['A', '1'], ['B', '2']]), 'A: 1\nB: 2');
});

test('bodies, sizes and status kinds', () => {
  assert.equal(prettyBody('{"a":[1,2]}', 'application/json'), '{\n  "a": [\n    1,\n    2\n  ]\n}');
  assert.equal(prettyBody('{broken', 'application/json'), '{broken');
  assert.equal(prettyBody('<p>hi</p>', 'text/html'), '<p>hi</p>');
  assert.equal(prettyBody(null, 'image/png'), '');
  assert.equal(sizeText(900), '900 B'); assert.equal(sizeText(2048), '2.0 KB'); assert.equal(sizeText(3 << 20), '3.0 MB');
  assert.deepEqual([200, 204, 302, 404, 500].map(statusKind), ['ok', 'ok', 'moved', 'bad', 'bad']);
  assert.deepEqual(withJsonType([], '{"a":1}'), [['Content-Type', 'application/json']]);
  assert.deepEqual(withJsonType([['content-type', 'text/plain']], '{"a":1}'), [['content-type', 'text/plain']]);
  assert.deepEqual(withJsonType([], 'a=1'), []);
});
