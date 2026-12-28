import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completionsAt, contextAt, hoverAt, componentsIn } from './reel-assist.js';

// The cursor goes where the | is in each sample.
const at = (src) => { const offset = src.indexOf('|'); return { text: src.replace('|', ''), offset }; };
const labels = (src) => { const { text, offset } = at(src); return completionsAt(text, offset).map((c) => c.label); };

test('contextAt: tag, attribute, value, and nothing inside text or after the tag closes', () => {
  assert.deepEqual(contextAt('<cl', 3), { kind: 'tag', prefix: 'cl' });
  assert.deepEqual(contextAt('<clip id="a" al', 15), { kind: 'attr', tag: 'clip', prefix: 'al' });
  assert.deepEqual(contextAt('<beat pos="bo', 13), { kind: 'value', tag: 'beat', attr: 'pos', prefix: 'bo' });
  assert.equal(contextAt('<p>hi', 5).kind, 'none');
  assert.equal(contextAt('<clip id="a">', 13).kind, 'none');
});

test('tag completion offers every schema tag and the components in the file', () => {
  const got = labels('<component name="card" props="title">\n</component>\n<|');
  for (const tag of ['reel', 'clip', 'beat', 'bars', 'end', 'card']) assert.ok(got.includes(tag), tag);
});

test('attribute completion lists the tag attributes once, minus those already written', () => {
  const got = labels('<clip id="hero" |');
  assert.ok(got.includes('alt') && got.includes('length') && got.includes('from'));
  assert.ok(!got.includes('id'), 'id is already written');
});

test('value completion for a known attribute, and none for an unknown one', () => {
  assert.deepEqual(labels('<beat pos="|'), ['bottom-left', 'right']);
  assert.deepEqual(labels('<beat foo="|'), []);
});

test('value completion is per tag and attribute: mesh.shape, lamp.type, and a common attribute like split', () => {
  assert.ok(labels('<mesh shape="|').includes('torus-knot'));
  assert.ok(labels('<mesh material="|').includes('satin'));
  assert.deepEqual(labels('<lamp type="|'), ['key', 'fill', 'rim', 'point', 'spot', 'area']);
  assert.deepEqual(labels('<h1 split="|'), ['lines', 'words', 'chars']);
  assert.deepEqual(labels('<scene env="|').slice(0, 2), ['studio', 'softbox']);
  assert.deepEqual(labels('<mesh pos="|'), []);
});

test('component props complete inside a component tag', () => {
  const got = labels('<component name="card" props="title,body">\n</component>\n<card |');
  assert.ok(got.includes('title') && got.includes('body'));
});

test('snippets are offered in tag context and insert without the leading <', () => {
  const { text, offset } = at('<|');
  const snip = completionsAt(text, offset).find((c) => c.label === 'Reel page');
  assert.equal(snip.kind, 'snippet');
  assert.equal(snip.filter, 'reel');
  assert.ok(snip.insert.startsWith('reel title="'), snip.insert);
});

test('componentsIn reads name and props', () => {
  assert.deepEqual(componentsIn('<component name="card" props="a, b">'), { card: ['a', 'b'] });
});

test('hover: tag, attribute and value names give their schema text', () => {
  assert.match(hoverAt('<clip id="a">', 2), /^`<clip>`: .+/);
  assert.match(hoverAt('<clip id="a" alt="x">', 14), /^\*\*alt\*\*: /);
  assert.match(hoverAt('<beat pos="right">', 7), /^\*\*pos\*\*: /);
  assert.equal(hoverAt('just words', 2), null);
});
