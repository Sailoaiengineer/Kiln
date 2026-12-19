import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { THEMES, getTheme, setTheme } from './theme.js';

const realStorage = globalThis.localStorage;
const realDocument = globalThis.document;
let store;

beforeEach(() => {
  store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  globalThis.document = { documentElement: { dataset: {} } };
});

afterEach(() => {
  globalThis.localStorage = realStorage;
  globalThis.document = realDocument;
});

test('defaults to dark-modern when nothing is stored', () => {
  assert.equal(getTheme(), 'dark-modern');
});

test('setTheme stores the id and sets data-theme', () => {
  assert.equal(setTheme('dark-plus'), 'dark-plus');
  assert.equal(store.get('kiln.theme'), 'dark-plus');
  assert.equal(document.documentElement.dataset.theme, 'dark-plus');
  assert.equal(getTheme(), 'dark-plus');
});

test('an unknown stored id falls back to the default', () => {
  store.set('kiln.theme', 'neon-pink');
  assert.equal(getTheme(), 'dark-modern');
});

test('setTheme with an unknown id applies the default', () => {
  setTheme('dark-plus');
  assert.equal(setTheme('nope'), 'dark-modern');
  assert.equal(document.documentElement.dataset.theme, 'dark-modern');
});

test('works without localStorage or document (tests, SSR)', () => {
  delete globalThis.localStorage;
  delete globalThis.document;
  assert.equal(getTheme(), 'dark-modern');
  assert.equal(setTheme('dark-plus'), 'dark-plus');
});

test('THEMES lists both themes with labels', () => {
  assert.deepEqual(THEMES.map((t) => t.id), ['dark-modern', 'dark-plus']);
  assert.ok(THEMES.every((t) => t.label));
});
