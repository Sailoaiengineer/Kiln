import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileReel, compileReelApart } from './index.js';
import { availableParallelism } from 'node:os';

// Fixtures are compile.js's own output (tools/fixtures.mjs in reelc/), so this runs without the Reel repo.
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const page = body => new Map([['index.reel', `<reel title="t">${body}</reel>`]]);

test('every fixture compiles to exactly what compile.js produced', () => {
  const files = readdirSync(FIXTURES).filter(f => f.endsWith('.json')).sort();
  assert.ok(files.length >= 40);
  for (const f of files) {
    const { name, files: tree, expect } = JSON.parse(readFileSync(join(FIXTURES, f), 'utf8'));
    const r = compileReel(new Map(Object.entries(tree)), 'index.reel');
    if (expect.error) {
      assert.equal(r.error?.message, expect.error.message, name);
      assert.equal(r.error?.line ?? null, expect.error.line, name);
      assert.equal(r.error?.tag ?? null, expect.error.tag, name);
    } else {
      assert.equal(r.error, null, name);
      assert.equal(r.html, expect.html, name);
      assert.deepEqual(r.warnings, expect.warnings, name);
    }
  }
});

test('entry in a folder: the Reel root is that folder and imports resolve under it', () => {
  const files = new Map([
    ['site/index.reel', '<reel title="t"><import src="parts.reel" /><card>hi</card></reel>'],
    ['site/parts.reel', '<reel title="x"><component name="card"><b><slot /></b></component></reel>'],
    ['secret.reel', '<reel title="leak"><component name="card">no</component></reel>'],
  ]);
  const r = compileReel(files, 'site/index.reel');
  assert.equal(r.error, null);
  assert.match(r.html, /<b>hi<\/b>/);
});

test('a Reel root never reads outside its folder', () => {
  const r = compileReel(new Map([['site/index.reel', '<reel title="t"><data src="../secret.json" as="s" /></reel>'], ['secret.json', '{}']]), 'site/index.reel');
  assert.match(r.error.message, /outside the Reel folder/);
});

test('bad Reel source is an error value, not an exception', () => {
  assert.match(compileReel(page('<beat pos="top">x</beat>'), 'index.reel').error.message, /<beat>: pos="top" must be/);
  assert.equal(compileReel(page('<p>{nope}</p>'), 'index.reel').error.message, '{nope}: nope is not defined');
  assert.equal(compileReel(new Map(), 'index.reel').error.message, 'index.reel not found');
});

test('frames are not readable here: a clip without frames="" and bg="auto" are clear errors', () => {
  assert.match(compileReel(page('<clip id="hero"></clip>'), 'index.reel').error.message, /no frames for "hero"/);
  const auto = compileReel(page('<clip id="hero" frames="2" alt="a"></clip>').set('index.reel', '<reel title="t" bg="auto"><clip id="hero" frames="2" alt="a"></clip></reel>'), 'index.reel');
  assert.match(auto.error.message, /bg="auto" needs the first frame of clip "hero"/);
});

test('hostile: a megabyte of junk compiles to text', () => {
  let junk = '';
  for (let i = 0; i < 1 << 20; i++) junk += String.fromCharCode(32 + ((i * 7919) % 90));
  const r = compileReel(page(junk), 'index.reel');
  assert.equal(r.error, null);
  assert.ok(r.html.length > 1 << 20);
});

test('hostile: unterminated tags and runs of attributes stay linear', () => {
  const t = Date.now();
  assert.equal(compileReel(page('<a ' + ' '.repeat(20000) + 'x'), 'index.reel').error, null);
  assert.equal(compileReel(page('<p' + ' a="x"'.repeat(20000)), 'index.reel').error, null);
  assert.ok(Date.now() - t < 3000);
});

test('hostile: deep nesting, recursive components and import cycles are errors', () => {
  assert.match(compileReel(page('<div>'.repeat(260) + 'x' + '</div>'.repeat(260)), 'index.reel').error.message, /nested more than 200 levels/);
  assert.match(compileReel(page('<component name="r"><div><r /></div></component><r />'), 'index.reel').error.message, /using itself/);
  const cycle = new Map([['index.reel', '<reel title="t"><import src="a.reel" /></reel>'], ['a.reel', '<reel title="x"><import src="a.reel" /></reel>']]);
  assert.match(compileReel(cycle, 'index.reel').error.message, /imports nest too deeply/);
});

test('hostile: loops stop at the step limit or the 8 MB output limit', () => {
  // 300^3 empty iterations: no output, so only the step limit can stop it
  const nested = '<each in="a" as="x"><each in="a" as="y"><each in="a" as="z"></each></each></each>';
  const many = new Map([['index.reel', `<reel title="t"><data src="a.json" as="a" />${nested}</reel>`], ['a.json', JSON.stringify(Array.from({ length: 300 }, (_, i) => i))]]);
  assert.match(compileReel(many, 'index.reel').error.message, /steps exceed the limit/);
  const big = new Map([['index.reel', '<reel title="t"><data src="a.json" as="a" /><each in="a" as="x"><p>xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx{x}</p></each></reel>'], ['a.json', JSON.stringify(Array.from({ length: 200000 }, (_, i) => i))]]);
  assert.match(compileReel(big, 'index.reel').error.message, /8 MB output limit/);
  assert.match(compileReel(page('<p>{"x".repeat(1e9)}</p>'), 'index.reel').error.message, /output limit/);
});

test('hostile: prototype names are plain names', () => {
  // __proto__ as an attribute is dropped by the parser, as it always was; constructor is an ordinary name
  const r = compileReel(page('<p constructor="1" __proto__="2">x</p>'), 'index.reel');
  assert.equal(r.error, null);
  assert.match(r.html, /<p constructor="1">x<\/p>/);
  assert.match(compileReel(page('<let name="constructor" value="{7}" /><p>{constructor}</p>'), 'index.reel').html, /<p>7<\/p>/);
  assert.equal(compileReel(page('<constructor>x</constructor>'), 'index.reel').error, null);
});

test('hostile: lone surrogates in the source become U+FFFD and compile', () => {
  const r = compileReel(page('<p>a \uD83D b \uDE00 {"x"}</p>'), 'index.reel');
  assert.equal(r.error, null);
  assert.match(r.html, /<p>a \uFFFD b \uFFFD x<\/p>/u);
});

test('hostile: a trap (out of wasm memory) is an error, and the next compile works', () => {
  const huge = page('x'.repeat(14 << 20));
  const r = compileReel(huge, 'index.reel');
  assert.ok(r.error, 'a 14 MB page is refused');
  assert.match(r.error.message, /too large|too deeply|failed/);
  assert.equal(compileReel(page('<p>ok</p>'), 'index.reel').error, null);
});

test('a slow page does not hold up the next person\'s page: pages compile in several workers', { skip: availableParallelism() < 2 && 'one CPU: one worker' }, async () => {
  const list = JSON.stringify(Array.from({ length: 40 }, (_, i) => i));
  const slow = page(`<let name="l" value='{${list}}' />${'<each in="l" as="a">'.repeat(5)}<if test="false">x</if>${'</each>'.repeat(5)}`);
  let slowDone = false;
  const pending = compileReelApart('slow', slow, 'index.reel').then((r) => { slowDone = true; return r; });
  const quick = await compileReelApart('quick', page('<p>quick</p>'), 'index.reel');
  assert.match(quick.html, /<p>quick<\/p>/);
  assert.equal(slowDone, false, 'the quick page did not wait for the slow one');
  assert.ok((await pending).error);
});

test('a page built to be slow is cut off without blocking the server, and the next page still compiles', async () => {
  const list = JSON.stringify(Array.from({ length: 40 }, (_, i) => i));
  const slow = page(`<let name="l" value='{${list}}' />${'<each in="l" as="a">'.repeat(5)}<if test="false">x</if>${'</each>'.repeat(5)}`);
  let beats = 0;
  const beat = setInterval(() => beats++, 20);
  const t0 = Date.now();
  const [bad, good] = await Promise.all([compileReelApart('p1', slow, 'index.reel'), compileReelApart('p2', page('<p>hi</p>'), 'index.reel')]);
  clearInterval(beat);
  assert.ok(bad.error, 'refused');
  assert.ok(Date.now() - t0 < 6000);
  assert.ok(beats * 20 > (Date.now() - t0) / 3, `the main thread kept running (${beats} beats)`);
  assert.match(good.html, /<p>hi<\/p>/);
  for (const text of ['one', 'two']) assert.match((await compileReelApart('p3', page(text), 'index.reel')).html, new RegExp(text)); // the same worker again
});

test('an unchanged page is answered from its last result; an edited import is compiled again', async () => {
  const files = new Map([['site/index.reel', '<reel title="t"><import src="parts.reel" /><card /></reel>'], ['site/parts.reel', '<reel title="x"><component name="card"><b>one</b></component></reel>']]);
  const first = await compileReelApart('cache', files, 'site/index.reel');
  assert.match(first.html, /<b>one<\/b>/);
  assert.equal((await compileReelApart('cache', new Map(files), 'site/index.reel')).html, first.html);
  files.set('site/parts.reel', '<reel title="x"><component name="card"><i>two</i></component></reel>');
  assert.match((await compileReelApart('cache', files, 'site/index.reel')).html, /<i>two<\/i>/);
});

test('text in the page and in its imports arrives intact, multi-byte characters included', () => {
  const files = new Map([['index.reel', '<reel title="t"><import src="parts.reel" /><p>ü</p><card /></reel>'], ['parts.reel', '<reel title="x"><component name="card">café € 😀</component></reel>']]);
  const r = compileReel(files, 'index.reel');
  assert.equal(r.error, null);
  assert.match(r.html, /<p>ü<\/p>\s*café € 😀/);
});

test('files need only keys() and get(), as the preview passes them', () => {
  const m = new Map([['index.reel', '<reel title="t"><data src="d.json" as="d" /><p>{d}</p></reel>'], ['d.json', '7']]);
  assert.match(compileReel({ keys: () => m.keys(), get: (p) => m.get(p) }, 'index.reel').html, /<p>7<\/p>/);
});
