import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampSidebarW, SIDEBAR_MIN } from './layout.js';

test('side bar width stays between 170px and half the window', () => {
  assert.equal(clampSidebarW(100, 1600), SIDEBAR_MIN);
  assert.equal(clampSidebarW(260, 1600), 260);
  assert.equal(clampSidebarW(900, 1600), 800);
  assert.equal(clampSidebarW(333.4, 1600), 333);
});
