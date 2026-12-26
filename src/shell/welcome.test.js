import { test } from 'node:test';
import assert from 'node:assert/strict';
import { walkthroughProgress, welcomeHtml } from './welcome.js';

const esc = (s) => String(s ?? '');
const ctx = {
  mark: '<svg></svg>', projects: [{ id: 'p1', name: 'Shop', role: 'Owner', online: 1 }], activity: [], mates: [], cur: null,
  currentId: 'p1', showOn: true, esc, av: () => '', userOf: () => ({ name: '' }), label: (p) => p.name, done: {},
};

test('walkthrough progress counts finished steps', () => {
  const p = walkthroughProgress({ project: true, team: true });
  assert.equal(p.count, 2);
  assert.equal(p.total, 3);
  assert.equal(p.pct, 67);
  assert.deepEqual(walkthroughProgress({}).pct, 0);
});

test('welcome page has the Kiln title, Start items and the startup checkbox', () => {
  const html = welcomeHtml(ctx);
  assert.match(html, /<h1 class="wel-title">Kiln<\/h1>/);
  assert.match(html, /Open a file, folder, or project to start editing\./);
  for (const t of ['New File...', 'Open File...', 'Open Folder...', 'Import from GitHub...']) assert.match(html, new RegExp(t.replace(/\./g, '\\.')));
  assert.match(html, /id="wel-show" checked/);
  assert.match(html, /0 of 3 completed/);
  assert.doesNotMatch(html, /team chat|shared AI|Invite teammates with Share|data-act="dm-go"/);
});

test('personal welcome tells people to create a project before inviting anyone', () => {
  const html = welcomeHtml({ ...ctx, cur: { id: 'p0', name: 'Personal', personal: true }, personal: true });
  assert.match(html, /Personal is only for you/);
  assert.doesNotMatch(html, /Invite teammates with Share/);
});

test('the startup checkbox is unchecked when turned off', () => {
  assert.doesNotMatch(welcomeHtml({ ...ctx, showOn: false }), /id="wel-show" checked/);
});
