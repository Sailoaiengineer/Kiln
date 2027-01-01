import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cssUrl } from './icon-url.js';

test('an engine icon address is passed through encoded once, not twice', () => {
  const path = '/c:/Users/Sailesh/AppData/Roaming/Kiln/extensions/pub.ext-1.0.0/media/icon.svg';
  const url = `http://127.0.0.1:5123/stable-abc/vscode-remote-resource?path=${encodeURIComponent(path)}&tkn=0f0f`;
  assert.equal(cssUrl(url), `url('${url}')`);
  // The old code, encodeURI(decodeURI(url)), turned %2F into %252F because decodeURI keeps %2F and encodeURI encodes its %.
  assert.ok(!cssUrl(url).includes('%25'));
});

test('a path with spaces and non-ASCII letters stays as encoded', () => {
  const url = `http://127.0.0.1:1/q-c/vscode-remote-resource?path=${encodeURIComponent('/home/me/Kiln Projects/é.svg')}&tkn=1`;
  assert.equal(cssUrl(url), `url('${url}')`);
});

test('characters that would break the CSS string are escaped, and & stays a query separator', () => {
  assert.equal(cssUrl(`http://h/a'b"c\\d(e)f g`), `url('http://h/a%27b%22c%5Cd%28e%29f%20g')`);
  assert.equal(cssUrl('http://h/<x>?a=1&b=2'), `url('http://h/%3Cx%3E?a=1&b=2')`);
  assert.equal(cssUrl(undefined), `url('')`);
});
