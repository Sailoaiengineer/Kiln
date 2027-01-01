// The Git section with a stand-in host: what it shows and what it asks the server, after a yes only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountGit } from './git-view.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
const INFO = {
  git: true, branch: 'main', clean: false, more: false,
  branches: [{ name: 'idea', current: false }, { name: 'main', current: true }],
  commits: [
    { sha: 'c'.repeat(40), short: 'ccccccc', subject: 'Add <b>bold</b> header', author: 'Ana', date: Date.now() - 120_000, pushed: false, merge: false, first: false },
    { sha: 'b'.repeat(40), short: 'bbbbbbb', subject: 'Fix the menu', author: 'Ana', date: Date.now() - 7200_000, pushed: true, merge: false, first: false },
    { sha: 'a'.repeat(40), short: 'aaaaaaa', subject: 'First', author: 'Ana', date: Date.now() - 86400_000 * 30, pushed: true, merge: false, first: true },
  ],
};

function setup({ yes = true, info = INFO, fail = null } = {}) {
  const on = {};
  const host = { innerHTML: '', addEventListener: (t, f) => { on[t] = f; }, removeEventListener: () => {}, contains: () => true };
  const sent = [], asked = [], toasts = [];
  const api = {
    get: async () => structuredClone(info),
    post: async (url, body) => { sent.push([url, body]); if (fail) throw new Error(fail); return { ...structuredClone(info), commits: info.commits.slice(1) }; },
  };
  const view = mountGit(host, { projectId: 'p1', api, canEdit: () => true, toast: (t) => toasts.push(t), icon: (n) => `[${n}]`,
    confirm: async (title, text, ok) => { asked.push({ title, text, ok }); return yes; } });
  // A click on a button the markup has: data-gv and, for a row, data-n.
  const click = async (gv, n) => { await on.click({ target: { closest: () => ({ tagName: 'BUTTON', dataset: { gv, n: n == null ? undefined : String(n) } }) } }); await tick(); };
  return { host, view, sent, asked, toasts, click, on };
}

test('shows the branch, the commits newest first, and which can be undone; words are escaped', async () => {
  const w = setup(); await tick();
  const h = w.host.innerHTML;
  assert.match(h, /Git: main/);
  assert.match(h, /Add &lt;b&gt;bold&lt;\/b&gt; header/, 'a commit message is never markup');
  assert.ok(h.indexOf('Add &lt;b&gt;') < h.indexOf('Fix the menu') && h.indexOf('Fix the menu') < h.indexOf('First'));
  assert.match(h, /2 minutes ago <span class="gv-tag">not pushed<\/span>/);
  assert.equal((h.match(/data-gv="undo-last"/g) || []).length, 1, 'only the newest unpushed commit');
  assert.equal((h.match(/data-gv="revert"/g) || []).length, 2, 'not the first commit');
  assert.match(h, /<option value="idea"/);
  assert.match(h, /not committed yet/);
});

test('Undo Commit asks first, then sends the commit with confirmed', async () => {
  const w = setup(); await tick();
  await w.click('undo-last', 0);
  assert.equal(w.asked[0].title, 'Undo the last commit?');
  assert.match(w.asked[0].text, /stay in your files/);
  assert.deepEqual(w.sent, [['/api/folder/p1/git/undo-last', { sha: 'c'.repeat(40), confirmed: true }]]);
  assert.doesNotMatch(w.host.innerHTML, /bold/, 'the new history is shown');
  assert.match(w.toasts[0], /still in your files/);
});

test('No sends nothing; Revert and Switch send what was chosen; a refusal is shown', async () => {
  const no = setup({ yes: false }); await tick();
  await no.click('revert', 1); await no.click('switch');
  assert.equal(no.asked.length, 2); assert.deepEqual(no.sent, []);
  const w = setup(); await tick();
  await w.click('revert', 1);
  assert.deepEqual(w.sent.at(-1), ['/api/folder/p1/git/revert', { sha: 'b'.repeat(40) }]);
  await w.click('switch');
  assert.deepEqual(w.sent.at(-1), ['/api/folder/p1/git/switch', { branch: 'idea' }]);
  const bad = setup({ fail: 'This commit could not be undone, so nothing changed.' }); await tick();
  await bad.click('revert', 1);
  assert.match(bad.host.innerHTML, /role="alert">This commit could not be undone/);
});

test('a folder that is not a repository shows no section', async () => {
  const w = setup({ info: { git: false } }); await tick();
  assert.equal(w.host.innerHTML, '');
});
