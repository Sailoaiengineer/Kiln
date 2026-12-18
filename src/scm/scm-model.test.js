import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  esc, hasRole, statusBadge, sortChanges, summarize, langOf, commitMessageError, branchError,
  projectNameError, projectNameFor, repoKey, filterRepos, mergeRepos, shortSha, countOf, plural, reconcileSelection,
  isTokenRejected, githubErrorMessage, githubErrorFromHash, isGitHubAuthUrl,
} from './scm-model.js';

test('isGitHubAuthUrl: only https://github.com/ addresses may be opened from the OAuth start response', () => {
  assert.equal(isGitHubAuthUrl('https://github.com/login/oauth/authorize?client_id=x'), true);
  assert.equal(isGitHubAuthUrl('https://github.com.evil.example/login'), false);
  assert.equal(isGitHubAuthUrl('http://github.com/login/oauth/authorize'), false);
  assert.equal(isGitHubAuthUrl('javascript:alert(1)'), false);
  assert.equal(isGitHubAuthUrl('/api/github/oauth/start'), false);
  assert.equal(isGitHubAuthUrl(undefined), false);
});

test('isTokenRejected: only the 400 revoked-token answer sends the user back to the connect card', () => {
  assert.equal(isTokenRejected({ status: 400, message: 'Your GitHub token was rejected. Reconnect GitHub.' }), true);
  assert.equal(isTokenRejected({ status: 400, message: 'name: required' }), false);
  assert.equal(isTokenRejected({ status: 500, message: 'Your GitHub token was rejected.' }), false);
  assert.equal(isTokenRejected(new Error('network down')), false);
  assert.equal(isTokenRejected(undefined), false);
});

test('githubErrorFromHash and githubErrorMessage: readable text for each OAuth return code', () => {
  assert.equal(githubErrorFromHash('#scm&github_error=denied'), 'denied');
  assert.equal(githubErrorFromHash('#scm?github_error=provider_error'), 'provider_error');
  assert.equal(githubErrorFromHash('#scm'), null);
  assert.equal(githubErrorFromHash(''), null);
  assert.match(githubErrorMessage('state'), /expired/);
  assert.match(githubErrorMessage('denied'), /cancelled/);
  assert.match(githubErrorMessage('missing_code'), /code/);
  assert.match(githubErrorMessage('provider_error'), /error/);
  assert.match(githubErrorMessage('something_new'), /failed/);
});

test('esc: escapes every HTML-significant character and tolerates null', () => {
  assert.equal(esc(`<img src=x onerror="a&b">'`), '&lt;img src=x onerror=&quot;a&amp;b&quot;&gt;&#39;');
  assert.equal(esc(null), '');
  assert.equal(esc(42), '42');
});

test('hasRole: Owner > Admin > Editor > Viewer, unknown roles reach nothing', () => {
  assert.equal(hasRole('Owner', 'Admin'), true);
  assert.equal(hasRole('Admin', 'Admin'), true);
  assert.equal(hasRole('Editor', 'Admin'), false);
  assert.equal(hasRole('Editor', 'Editor'), true);
  assert.equal(hasRole('Viewer', 'Editor'), false);
  assert.equal(hasRole(undefined, 'Viewer'), false);
});

test('statusBadge: maps added, modified and deleted; unknown or prototype keys get a neutral badge', () => {
  assert.deepEqual(statusBadge('added'), { letter: 'A', label: 'Added', cls: 'A' });
  assert.deepEqual(statusBadge('modified'), { letter: 'M', label: 'Modified', cls: 'M' });
  assert.deepEqual(statusBadge('deleted'), { letter: 'D', label: 'Deleted', cls: 'D' });
  assert.deepEqual(statusBadge('renamed'), { letter: '?', label: 'Changed', cls: '' });
  assert.equal(statusBadge('toString').letter, '?');
});

test('sortChanges: sorts by path with numeric runs and does not mutate the input', () => {
  const input = [{ path: 'src/file10.js' }, { path: 'src/file2.js' }, { path: 'README.md' }];
  assert.deepEqual(sortChanges(input).map((c) => c.path), ['README.md', 'src/file2.js', 'src/file10.js']);
  assert.equal(input[0].path, 'src/file10.js');
});

test('summarize: counts per status and the total', () => {
  const s = summarize([{ status: 'added' }, { status: 'modified' }, { status: 'modified' }, { status: 'deleted' }, { status: 'constructor' }]);
  assert.deepEqual(s, { added: 1, modified: 2, deleted: 1, total: 5 });
  assert.deepEqual(summarize([]), { added: 0, modified: 0, deleted: 0, total: 0 });
});

test('langOf: language from extension, case-insensitive, plaintext for anything unknown', () => {
  assert.equal(langOf('src/App.TSX'), 'typescript');
  assert.equal(langOf('main.py'), 'python');
  assert.equal(langOf('Makefile'), 'makefile');
  assert.equal(langOf('notes.xyz'), 'plaintext');
  assert.equal(langOf('weird.constructor'), 'plaintext');
});

test('commitMessageError: required, trimmed, capped at 2000 characters', () => {
  assert.match(commitMessageError(''), /Write a commit message/);
  assert.match(commitMessageError('   \n '), /Write a commit message/);
  assert.equal(commitMessageError('Fix the lamp'), '');
  assert.equal(commitMessageError('x'.repeat(2000)), '');
  assert.match(commitMessageError('x'.repeat(2001)), /under 2000/);
});

test('branchError: accepts normal branch names and refuses what git refuses', () => {
  assert.equal(branchError('main'), '');
  assert.equal(branchError('feature/lamp-2'), '');
  assert.equal(branchError('  main  '), '');
  assert.match(branchError(''), /Enter a branch name/);
  assert.match(branchError('my branch'), /cannot contain spaces/);
  assert.match(branchError('a..b'), /cannot contain/);
  assert.match(branchError('a~1'), /cannot contain/);
  assert.match(branchError('a\\b'), /cannot contain/);
  assert.match(branchError('-main'), /not valid/);
  assert.match(branchError('release/'), /not valid/);
  assert.match(branchError('main.lock'), /not valid/);
  assert.match(branchError('x'.repeat(256)), /at most 255/);
});

test('branchError refuses names the server would refuse only after the project exists', () => {
  assert.match(branchError('feat+x'), /can only use letters/);
  assert.match(branchError('feat@x'), /can only use letters/);
  assert.match(branchError('feat/.hidden'), /not valid/);
  assert.match(branchError('fix/x.lock/y'), /not valid/);
  assert.equal(branchError('release/v1.2_rc-3'), '');
});

test('projectNameError and projectNameFor match the server project-name rule', () => {
  assert.equal(projectNameError('my-game_2.0'), '');
  assert.match(projectNameError(''), /Name the project/);
  assert.match(projectNameError('-lead'), /Start with a letter/);
  assert.match(projectNameError('has space'), /Use letters/);
  assert.match(projectNameError('x'.repeat(61)), /up to 60/);
  assert.equal(projectNameFor('my-game'), 'my-game');
  assert.equal(projectNameFor('.github'), 'github');
  assert.equal(projectNameFor('my app'), 'my-app');
  assert.equal(projectNameFor('***'), 'repo');
  assert.equal(projectNameError(projectNameFor('.dotfiles')), '');
});

test('filterRepos: case-insensitive owner/name match, empty query keeps all', () => {
  const repos = [{ owner: 'Acme', name: 'Lamp-Kit' }, { owner: 'sam', name: 'crate' }];
  assert.equal(filterRepos(repos, '').length, 2);
  assert.deepEqual(filterRepos(repos, ' lamp'), [repos[0]]);
  assert.deepEqual(filterRepos(repos, 'SAM/cr'), [repos[1]]);
  assert.deepEqual(filterRepos(repos, 'nothing'), []);
  assert.equal(repoKey(repos[0]), 'Acme/Lamp-Kit');
});

test('mergeRepos: appends a page and drops repeats, keeping first-seen order', () => {
  const a = [{ owner: 'o', name: 'a' }, { owner: 'o', name: 'b' }];
  const b = [{ owner: 'o', name: 'b' }, { owner: 'o', name: 'c' }];
  assert.deepEqual(mergeRepos(a, b).map((r) => r.name), ['a', 'b', 'c']);
  assert.deepEqual(mergeRepos([], []), []);
});

test('shortSha, countOf and plural', () => {
  assert.equal(shortSha('0123456789abcdef'), '0123456');
  assert.equal(shortSha(undefined), '');
  assert.equal(countOf(3), 3);
  assert.equal(countOf(['a', 'b']), 2);
  assert.equal(countOf(-4), 0);
  assert.equal(countOf(undefined), 0);
  assert.equal(plural(1, 'file'), '1 file');
  assert.equal(plural(2, 'file'), '2 files');
  assert.equal(plural(2, 'conflict', 'conflicts'), '2 conflicts');
});

test('reconcileSelection: first load selects all, later loads keep unticks and tick new files', () => {
  const first = reconcileSelection(new Set(), new Set(), ['a.js', 'b.js']);
  assert.deepEqual([...first.selected], ['a.js', 'b.js']);
  const unticked = new Set(['a.js']); // user unticked b.js
  const next = reconcileSelection(unticked, first.known, ['a.js', 'b.js', 'c.js']);
  assert.deepEqual([...next.selected].sort(), ['a.js', 'c.js']);
  const gone = reconcileSelection(next.selected, next.known, ['c.js']);
  assert.deepEqual([...gone.selected], ['c.js']);
  assert.deepEqual([...gone.known], ['c.js']);
});
