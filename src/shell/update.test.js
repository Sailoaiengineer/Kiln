import { test } from 'node:test';
import assert from 'node:assert/strict';
import { servedEntry, isNewBuild, checkDelay, updateView, CHECK_GAP_MS } from './update.js';

const page = (name) => `<!DOCTYPE html><html><head><script type="module" crossorigin src="./assets/${name}.js"></script></head><body><div id="app"></div></body></html>`;
const base = 'https://kiln.example/app/index.html';

test('the served entry script resolves against the page', () => {
  assert.equal(servedEntry(page('index-a1'), base), 'https://kiln.example/app/assets/index-a1.js');
  assert.equal(servedEntry('<html></html>', base), null);
});

test('a tab is stale only when the server names another entry script', () => {
  const running = 'https://kiln.example/app/assets/index-a1.js';
  assert.equal(isNewBuild(running, page('index-a1'), base), false);
  assert.equal(isNewBuild(running, page('index-b2'), base), true);
  assert.equal(isNewBuild(running, '<html>no script</html>', base), false);
  assert.equal(isNewBuild(undefined, page('index-b2'), base), false);
});

test('checks wait at least the gap after the last one, plus jitter', () => {
  assert.equal(checkDelay(1000, 1000 - CHECK_GAP_MS, 7), 7);
  assert.equal(checkDelay(1000, 1000 - 60_000, 0), CHECK_GAP_MS - 60_000);
  assert.equal(checkDelay(1000, 0, 0), CHECK_GAP_MS - 1000);
  assert.equal(checkDelay(1000, 1000 - CHECK_GAP_MS - 1, 5), 5);
});

test('an available desktop update pops once per version, then only the badge shows', () => {
  const s = { status: 'available', version: '0.5.0' };
  const first = updateView(s, null);
  assert.equal(first.pop, true);
  assert.equal(first.badge, 'Update available');
  assert.deepEqual(first.actions.map(([k]) => k), ['download', 'later']);
  assert.equal(updateView(s, first.key).pop, false);
  assert.equal(updateView({ status: 'available', version: '0.6.0' }, first.key).pop, true);
});

test('progress, ready and error always pop and show their own text', () => {
  assert.equal(updateView({ status: 'downloading', version: '0.5.0', percent: 42 }, '0.5.0').badge, 'Downloading 42%');
  assert.equal(updateView({ status: 'downloading', version: '0.5.0', percent: 42 }, '0.5.0').progress, 42);
  assert.equal(updateView({ status: 'downloading', version: '0.5.0' }, null).progress, true);
  const ready = updateView({ status: 'ready', version: '0.5.0' }, '0.5.0');
  assert.equal(ready.pop, true);
  assert.equal(ready.badge, 'Restart to update');
  assert.equal(ready.act, 'install');
  const err = updateView({ status: 'error', message: 'Network down' }, '0.5.0');
  assert.equal(err.msg, 'Network down');
  assert.equal(err.ic, 'triangle-alert');
  assert.equal(updateView({ status: 'error' }, null).msg, 'The update failed.');
});

test('a web tab offers a reload, keyed separately from any version', () => {
  const v = updateView({ status: 'available', web: true }, null);
  assert.equal(v.msg, 'A new version of Kiln is available');
  assert.equal(v.act, 'reload');
  assert.equal(v.key, 'web');
  assert.equal(updateView({ status: 'available', web: true }, 'web').pop, false);
});

test('idle, unknown or missing states show nothing', () => {
  assert.equal(updateView({ status: 'idle' }, null), null);
  assert.equal(updateView({ status: 'constructor' }, null), null);
  assert.equal(updateView(null, null), null);
});
