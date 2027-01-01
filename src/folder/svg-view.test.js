// SVG as a picture: drawn only as an <img> from a blob: URL, never put into the page as markup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSvg, showSvg, hideSvg } from './svg-view.js';

class El {
  constructor(tag) { this.tag = tag; this.kids = []; this.hidden = true; this.textContent = ''; }
  append(...k) { for (const c of k) { c.parent = this; this.kids.push(c); } }
  remove() { this.parent.kids.splice(this.parent.kids.indexOf(this), 1); }
  set innerHTML(v) { throw new Error('the viewer must never set innerHTML'); }
  find(tag) { return this.kids.find((k) => k.tag === tag); }
}
globalThis.document = { createElement: (t) => new El(t) };
globalThis.Image = class extends El { constructor() { super('img'); } };

const EVIL = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><circle r="5"/></svg>';

test('only .svg files open as a picture', () => {
  assert.ok(isSvg('a/logo.svg') && isSvg('ICON.SVG'));
  assert.ok(!isSvg('a.svgz') && !isSvg('svg.txt') && !isSvg(null));
});

test('an SVG with scripts is shown as an <img> from a blob: URL of its own text', async () => {
  const host = new El('div');
  let source = 0;
  showSvg(host, 'art/evil.svg', EVIL, () => { source++; });
  assert.equal(host.hidden, false);
  const img = host.find('img');
  assert.ok(img, 'an img element');
  assert.match(img.src, /^blob:/, 'a blob: URL, so nothing in the SVG runs');
  assert.equal(img.alt, 'art/evil.svg');
  assert.ok(!host.kids.some((k) => k.tag === 'svg' || k.tag === 'script' || k.tag === 'iframe' || k.tag === 'object'), 'never inlined');
  const blob = await (await import('node:buffer')).resolveObjectURL(img.src);
  assert.equal(blob.type, 'image/svg+xml');
  assert.equal(await blob.text(), EVIL, 'the picture is the file text as it is');
  host.find('button').onclick();
  assert.equal(source, 1, 'View Source asks for the text editor');
  assert.equal(host.find('button').textContent, 'View Source');
});

test('the old picture URL is freed when another SVG shows or the viewer closes', async () => {
  const { resolveObjectURL } = await import('node:buffer');
  const host = new El('div');
  showSvg(host, 'a.svg', '<svg/>', () => {});
  const first = host.find('img').src;
  const host2 = new El('div');
  showSvg(host2, 'b.svg', '<svg/>', () => {});
  assert.equal(resolveObjectURL(first), undefined, 'first URL freed');
  const second = host2.find('img').src;
  hideSvg();
  assert.equal(resolveObjectURL(second), undefined, 'freed on hide');
});

test('an empty or broken SVG says so and offers View Source', () => {
  const host = new El('div');
  showSvg(host, 'empty.svg', '   ', () => {});
  assert.equal(host.find('img'), undefined);
  assert.match(host.find('p').textContent, /empty/);
  const host2 = new El('div');
  showSvg(host2, 'bad.svg', 'not svg', () => {});
  host2.find('img').onerror();
  assert.equal(host2.find('img'), undefined);
  assert.match(host2.find('p').textContent, /could not draw/);
});
