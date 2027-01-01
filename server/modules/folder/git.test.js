import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGit } from './git.js';

// A real repo with three commits on main and a second branch, in a temp folder.
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'kiln-git-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' } }).trim();
  git('init', '-q', '-b', 'main');
  const commit = (file, text, msg) => { writeFileSync(join(dir, file), text); git('add', file); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD'); };
  const shas = [commit('a.txt', 'one\n', 'First'), commit('b.txt', 'two\n', 'Add b'), commit('a.txt', 'one\nmore\n', 'More in a')];
  git('branch', 'idea');
  const g = createGit({ root: () => dir });
  return { dir, git, commit, shas, g, read: (f) => readFileSync(join(dir, f), 'utf8'), done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('info lists the commits newest first, the branches, and which commits were never pushed', async () => {
  const r = repo();
  try {
    const i = await r.g.info('p');
    assert.equal(i.git, true);
    assert.equal(i.branch, 'main');
    assert.deepEqual(i.commits.map((c) => c.subject), ['More in a', 'Add b', 'First']);
    assert.equal(i.commits[2].first, true);
    assert.ok(i.commits.every((c) => c.pushed === false), 'no remote: nothing is pushed');
    assert.deepEqual(i.branches, [{ name: 'idea', current: false }, { name: 'main', current: true }]);
    assert.equal(i.clean, true);
    // A remote that has the first two commits: only the last is unpushed.
    const bare = mkdtempSync(join(tmpdir(), 'kiln-git-remote-'));
    execFileSync('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', 'origin', bare); r.git('push', '-q', 'origin', `${r.shas[1]}:refs/heads/main`); r.git('fetch', '-q', 'origin');
    assert.deepEqual((await r.g.info('p')).commits.map((c) => c.pushed), [false, true, true]);
    rmSync(bare, { recursive: true, force: true });
    assert.deepEqual(await createGit({ root: () => tmpdir() }).info('p'), { git: false });
  } finally { r.done(); }
});

test('revert adds a new commit that takes one change back', async () => {
  const r = repo();
  try {
    const i = await r.g.revert('p', r.shas[1]);
    assert.match(i.commits[0].subject, /^Revert "Add b"/);
    assert.equal(i.commits.length, 4, 'the history is kept');
    assert.throws(() => r.read('b.txt'));
    await assert.rejects(r.g.revert('p', r.shas[0]), /first commit/);
    await assert.rejects(r.g.revert('p', 'not-a-sha'), /Choose a commit/);
  } finally { r.done(); }
});

test('a revert that clashes changes nothing', async () => {
  const r = repo();
  try {
    r.commit('a.txt', 'changed again\n', 'Rewrite a');
    const before = r.git('rev-parse', 'HEAD');
    await assert.rejects(r.g.revert('p', r.shas[2]), (e) => e.status === 409 && /nothing changed/.test(e.message));
    assert.equal(r.git('rev-parse', 'HEAD'), before);
    assert.equal(r.read('a.txt'), 'changed again\n');
    assert.equal(r.git('status', '--porcelain'), '', 'no half-done revert is left');
  } finally { r.done(); }
});

test('undo last commit: only the last, only unpushed, only with a yes, and the changes stay in the files', async () => {
  const r = repo();
  try {
    await assert.rejects(r.g.undoLast('p', r.shas[2], false), /needs a yes/);
    await assert.rejects(r.g.undoLast('p', r.shas[1], true), /no longer the last commit/);
    const i = await r.g.undoLast('p', r.shas[2], true);
    assert.deepEqual(i.commits.map((c) => c.subject), ['Add b', 'First']);
    assert.equal(r.read('a.txt'), 'one\nmore\n', 'the change is still in the file');
    assert.match(r.git('status', '--porcelain'), /^M  a\.txt/, 'and ready to commit again');
    // Pushed: refused.
    r.git('commit', '-q', '-m', 'More in a again');
    const bare = mkdtempSync(join(tmpdir(), 'kiln-git-remote-'));
    execFileSync('git', ['init', '-q', '--bare', bare]);
    r.git('remote', 'add', 'origin', bare); r.git('push', '-q', 'origin', 'main');
    await assert.rejects(r.g.undoLast('p', r.git('rev-parse', 'HEAD'), true), /was pushed/);
    rmSync(bare, { recursive: true, force: true });
  } finally { r.done(); }
});

test('switch branch goes to a listed branch only, and git keeps changes it would overwrite', async () => {
  const r = repo();
  try {
    r.git('switch', '-q', 'idea'); r.commit('a.txt', 'idea\n', 'Idea'); r.git('switch', '-q', 'main');
    assert.equal((await r.g.switchBranch('p', 'idea')).branch, 'idea');
    assert.equal(r.read('a.txt'), 'idea\n');
    await assert.rejects(r.g.switchBranch('p', 'nope'), /Choose a branch/);
    writeFileSync(join(r.dir, 'a.txt'), 'not saved in git\n');
    await assert.rejects(r.g.switchBranch('p', 'main'), (e) => e.status === 409);
    assert.equal(r.read('a.txt'), 'not saved in git\n');
  } finally { r.done(); }
});
