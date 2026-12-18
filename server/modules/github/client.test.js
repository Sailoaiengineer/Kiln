import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGitHub, gitBlobSha } from './client.js';
import { HttpError } from '../../lib/http.js';

const TOKEN = 'github_pat_11ABCDEFG0_fake_token_for_tests';
const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);

// Records every request. reply(call) returns { status, body, headers } or throws to simulate a network failure.
function fakeGitHub(reply = () => ({ body: {} })) {
  const calls = [];
  const fetch = async (url, init) => {
    const call = {
      url,
      method: init.method,
      headers: init.headers,
      body: init.body === undefined ? undefined : JSON.parse(init.body),
      signal: init.signal,
    };
    calls.push(call);
    const { status = 200, body, headers = {} } = reply(call);
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  };
  return { fetch, calls };
}

function client(reply) {
  const f = fakeGitHub(reply);
  return { gh: createGitHub({ token: TOKEN, fetch: f.fetch }), calls: f.calls };
}

async function rejects(p, status, message) {
  const err = await p.then(() => assert.fail('expected a rejection'), (e) => e);
  assert.ok(err instanceof HttpError, `expected HttpError, got ${err}`);
  assert.equal(err.status, status);
  if (message !== undefined) assert.equal(err.message, message);
  assert.ok(!err.message.includes(TOKEN), 'error must not contain the token');
}

test('gitBlobSha equals git hash-object for known values', () => {
  // Computed with: printf '<text>' | git hash-object --stdin
  assert.equal(gitBlobSha('hello kiln\n'), 'f4b2259d521d5caba8fbd83050069629605265f3');
  assert.equal(gitBlobSha('héllo wörld ✓\n'), '2b03fb79bec73ce6b02bf976ef7c9f9ff36ec1ff');
  assert.equal(gitBlobSha(''), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
  assert.throws(() => gitBlobSha(Buffer.from('x')), TypeError);
});

test('every request carries the auth, accept, API version and user agent headers', async () => {
  const { gh, calls } = client(() => ({ body: { login: 'octo' } }));
  await gh.me();
  await gh.createBlob('acme', 'site', 'x');
  for (const c of calls) {
    assert.equal(c.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(c.headers.Accept, 'application/vnd.github+json');
    assert.equal(c.headers['X-GitHub-Api-Version'], '2022-11-28');
    assert.equal(c.headers['User-Agent'], 'Kiln');
    assert.ok(c.signal instanceof AbortSignal, 'request must carry a timeout signal');
  }
  assert.equal(calls[0].headers['Content-Type'], undefined);
  assert.equal(calls[1].headers['Content-Type'], 'application/json');
});

test('apiBase is honoured for GitHub Enterprise', async () => {
  const f = fakeGitHub(() => ({ body: { login: 'octo' } }));
  await createGitHub({ token: TOKEN, fetch: f.fetch, apiBase: 'https://ghe.example/api/v3' }).me();
  assert.equal(f.calls[0].url, 'https://ghe.example/api/v3/user');
});

test('me returns the login and the token scopes', async () => {
  const { gh, calls } = client(() => ({ body: { login: 'octo' }, headers: { 'x-oauth-scopes': 'repo, read:org' } }));
  assert.deepEqual(await gh.me(), { login: 'octo', scopes: ['repo', 'read:org'] });
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, 'https://api.github.com/user');
});

test('me reports no scopes for fine-grained tokens (no header)', async () => {
  const { gh } = client(() => ({ body: { login: 'octo' } }));
  assert.deepEqual(await gh.me(), { login: 'octo', scopes: [] });
});

test('getRepo maps the repository', async () => {
  const { gh, calls } = client(() => ({ body: { name: 'site', owner: { login: 'acme' }, private: true, default_branch: 'main' } }));
  assert.deepEqual(await gh.getRepo('acme', 'site'), { owner: 'acme', name: 'site', private: true, defaultBranch: 'main' });
  assert.equal(calls[0].url, 'https://api.github.com/repos/acme/site');
});

test('listRepos requests the requested page sorted by update and maps each repo', async () => {
  const { gh, calls } = client(() => ({ body: [{ name: 'site', owner: { login: 'acme' }, private: false, default_branch: 'trunk' }] }));
  assert.deepEqual(await gh.listRepos({ page: 3 }), [{ owner: 'acme', name: 'site', private: false, defaultBranch: 'trunk' }]);
  assert.equal(calls[0].url, 'https://api.github.com/user/repos?per_page=100&page=3&sort=updated');
  await gh.listRepos();
  assert.equal(calls[1].url, 'https://api.github.com/user/repos?per_page=100&page=1&sort=updated');
});

test('listRepos rejects a bad page before any request', async () => {
  const { gh, calls } = client();
  for (const page of [0, -1, 1.5, '2', NaN]) await rejects(gh.listRepos({ page }), 400, 'Invalid page');
  assert.equal(calls.length, 0);
});

test('listBranches follows pages until a short page and returns name and sha', async () => {
  const full = Array.from({ length: 100 }, (_, i) => ({ name: `b${i}`, commit: { sha: SHA } }));
  const { gh, calls } = client(({ url }) => ({
    body: url.endsWith('page=1') ? full : [{ name: 'main', commit: { sha: SHA2 } }],
  }));
  const branches = await gh.listBranches('acme', 'site');
  assert.equal(branches.length, 101);
  assert.deepEqual(branches[0], { name: 'b0', sha: SHA });
  assert.deepEqual(branches[100], { name: 'main', sha: SHA2 });
  assert.equal(calls[0].url, 'https://api.github.com/repos/acme/site/branches?per_page=100&page=1');
  assert.equal(calls[1].url, 'https://api.github.com/repos/acme/site/branches?per_page=100&page=2');
});

test('listBranches refuses a repository that never ends its pages', async () => {
  const full = Array.from({ length: 100 }, (_, i) => ({ name: `b${i}`, commit: { sha: SHA } }));
  const { gh } = client(() => ({ body: full }));
  await rejects(gh.listBranches('acme', 'site'), 413, 'Repository has too many branches to list');
});

test('getBranchHead returns the ref sha and encodes branch segments', async () => {
  const { gh, calls } = client(() => ({ body: { ref: 'refs/heads/feat/ü', object: { sha: SHA } } }));
  assert.equal(await gh.getBranchHead('acme', 'site', 'feat/ü'), SHA);
  assert.equal(calls[0].url, 'https://api.github.com/repos/acme/site/git/ref/heads/feat/%C3%BC');
});

test('getTree returns blobs only, recursively', async () => {
  const { gh, calls } = client(() => ({
    body: {
      truncated: false,
      tree: [
        { path: 'src', mode: '040000', type: 'tree', sha: SHA2 },
        { path: 'src/main.js', mode: '100644', type: 'blob', sha: SHA, size: 12 },
        { path: 'sub', mode: '160000', type: 'commit', sha: SHA2 },
      ],
    },
  }));
  assert.deepEqual(await gh.getTree('acme', 'site', SHA2), [{ path: 'src/main.js', mode: '100644', sha: SHA, size: 12, type: 'blob' }]);
  assert.equal(calls[0].url, `https://api.github.com/repos/acme/site/git/trees/${SHA2}?recursive=1`);
});

test('getTree refuses a truncated tree', async () => {
  const { gh } = client(() => ({ body: { truncated: true, tree: [] } }));
  await rejects(gh.getTree('acme', 'site', SHA), 413, 'Repository is too large to import');
});

test('getBlob decodes base64 bytes exactly, including binary data and wrapped lines', async () => {
  const bytes = Buffer.from([0, 255, 16, 128, 10, 13, 0, 1]);
  const { gh, calls } = client(() => ({ body: { encoding: 'base64', content: bytes.toString('base64') } }));
  assert.deepEqual(await gh.getBlob('acme', 'site', SHA), bytes);
  assert.equal(calls[0].url, `https://api.github.com/repos/acme/site/git/blobs/${SHA}`);

  const big = Buffer.alloc(200, 7);
  const wrapped = big.toString('base64').replace(/(.{60})/g, '$1\n');
  const w = client(() => ({ body: { encoding: 'base64', content: wrapped } }));
  assert.deepEqual(await w.gh.getBlob('acme', 'site', SHA), big);
});

test('getBlob decodes utf-8 blobs and rejects unknown encodings', async () => {
  const utf = client(() => ({ body: { encoding: 'utf-8', content: 'héllo' } }));
  assert.equal((await utf.gh.getBlob('acme', 'site', SHA)).toString('utf8'), 'héllo');
  const odd = client(() => ({ body: { encoding: 'latin1', content: 'x' } }));
  await rejects(odd.gh.getBlob('acme', 'site', SHA), 502, 'GitHub returned an unknown blob encoding');
});

test('getCommit returns sha, tree and parents', async () => {
  const { gh, calls } = client(() => ({ body: { sha: SHA, tree: { sha: SHA2 }, parents: [{ sha: SHA2 }] } }));
  assert.deepEqual(await gh.getCommit('acme', 'site', SHA), { sha: SHA, tree: SHA2, parents: [SHA2] });
  assert.equal(calls[0].url, `https://api.github.com/repos/acme/site/git/commits/${SHA}`);
});

test('createBlob posts utf-8 content and returns the new sha', async () => {
  const { gh, calls } = client(() => ({ body: { sha: SHA } }));
  assert.equal(await gh.createBlob('acme', 'site', 'hi\n'), SHA);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'https://api.github.com/repos/acme/site/git/blobs');
  assert.deepEqual(calls[0].body, { content: 'hi\n', encoding: 'utf-8' });
});

test('createTree sends base_tree and blob entries, with null sha meaning delete', async () => {
  const { gh, calls } = client(() => ({ body: { sha: SHA2 } }));
  const out = await gh.createTree('acme', 'site', SHA, [{ path: 'a.txt', sha: SHA2 }, { path: 'gone.txt', sha: null }]);
  assert.equal(out, SHA2);
  assert.equal(calls[0].url, 'https://api.github.com/repos/acme/site/git/trees');
  assert.deepEqual(calls[0].body, {
    base_tree: SHA,
    tree: [
      { path: 'a.txt', mode: '100644', type: 'blob', sha: SHA2 },
      { path: 'gone.txt', mode: '100644', type: 'blob', sha: null },
    ],
  });
});

test('createCommit posts message, tree and parents', async () => {
  const { gh, calls } = client(() => ({ body: { sha: SHA } }));
  assert.equal(await gh.createCommit('acme', 'site', { message: 'Sync', tree: SHA2, parents: [SHA2] }), SHA);
  assert.equal(calls[0].url, 'https://api.github.com/repos/acme/site/git/commits');
  assert.deepEqual(calls[0].body, { message: 'Sync', tree: SHA2, parents: [SHA2] });
});

test('updateRef patches the branch without force', async () => {
  const { gh, calls } = client(() => ({ body: { ref: 'refs/heads/main', object: { sha: SHA } } }));
  assert.equal(await gh.updateRef('acme', 'site', 'release/v1.2', SHA), undefined);
  assert.equal(calls[0].method, 'PATCH');
  assert.equal(calls[0].url, 'https://api.github.com/repos/acme/site/git/refs/heads/release/v1.2');
  assert.deepEqual(calls[0].body, { sha: SHA, force: false });
});

test('valid owners, repos and branches are accepted', async () => {
  const { gh, calls } = client(() => ({ body: { name: 'r', owner: { login: 'o' }, private: false, default_branch: 'main', object: { sha: SHA } } }));
  await gh.getRepo('acme-1', 'my.repo_x-1');
  await gh.getRepo('a', 'x'.repeat(100));
  for (const b of ['main', 'feature/x-1', 'release/v1.2.3', 'x'.repeat(255)]) await gh.getBranchHead('acme', 'site', b);
  assert.equal(calls.length, 6);
});

test('GitHub 401 becomes a token error', async () => {
  const { gh } = client(() => ({ status: 401, body: { message: 'Bad credentials' } }));
  await rejects(gh.me(), 401, 'GitHub token is invalid or expired');
});

test('403 or 429 with no rate limit left names the reset time', async () => {
  const headers = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1798000000' };
  const when = new Date(1798000000 * 1000).toISOString();
  for (const status of [403, 429]) {
    const { gh } = client(() => ({ status, body: { message: 'API rate limit exceeded' }, headers }));
    await rejects(gh.getRepo('acme', 'site'), 429, `GitHub rate limit reached. It resets at ${when}.`);
  }
});

test('rate limit without a reset header still reports a rate limit', async () => {
  const { gh } = client(() => ({ status: 403, headers: { 'x-ratelimit-remaining': '0' } }));
  await rejects(gh.getRepo('acme', 'site'), 429, 'GitHub rate limit reached. It resets at later.');
});

test('other 403 means the token lacks access', async () => {
  const { gh } = client(() => ({ status: 403, headers: { 'x-ratelimit-remaining': '4990' }, body: { message: 'Forbidden' } }));
  await rejects(gh.getRepo('acme', 'site'), 403, 'GitHub token lacks access to this repository');
});

test('404 explains where to look', async () => {
  const { gh } = client(() => ({ status: 404, body: { message: 'Not Found' } }));
  await rejects(gh.getBranchHead('acme', 'site', 'main'), 404, 'Not found on GitHub (check the repo name and token access)');
});

test('other GitHub failures become 502 with the message cut to 200 characters', async () => {
  const { gh } = client(() => ({ status: 500, body: { message: 'x'.repeat(300) } }));
  await rejects(gh.getCommit('acme', 'site', SHA), 502, 'x'.repeat(200));
  const bare = client(() => ({ status: 503 }));
  await rejects(bare.gh.getCommit('acme', 'site', SHA), 502, 'GitHub returned HTTP 503');
});

test('updateRef maps 422 to 409 and leaves other failures alone', async () => {
  const conflict = client(() => ({ status: 422, body: { message: 'Update is not a fast forward' } }));
  await rejects(conflict.gh.updateRef('acme', 'site', 'main', SHA), 409, 'GitHub has new commits on this branch. Pull first.');
  const other = client(() => ({ status: 500, body: { message: 'boom' } }));
  await rejects(other.gh.updateRef('acme', 'site', 'main', SHA), 502, 'boom');
});

test('a network failure becomes 502 Could not reach GitHub', async () => {
  const { gh } = client(() => { throw new TypeError('fetch failed'); });
  await rejects(gh.me(), 502, 'Could not reach GitHub');
});

test('a successful response without JSON is an error, not an empty result', async () => {
  const gh = createGitHub({ token: TOKEN, fetch: async () => new Response('<html>', { status: 200 }) });
  await rejects(gh.getBranchHead('acme', 'site', 'main'), 502, 'GitHub returned an unexpected response');
});

test('invalid owner, repo, branch or sha is rejected before any request', async () => {
  const { gh, calls } = client();
  const badOwners = ['../x', '-acme', 'ac/me', '', undefined, 'a'.repeat(40)];
  for (const owner of badOwners) await rejects(gh.getRepo(owner, 'site'), 400, 'Invalid owner');
  for (const repo of ['..', '.', 'a/b', 'r'.repeat(101), '', 'sp ace', null]) {
    await rejects(gh.getRepo('acme', repo), 400, 'Invalid repository name');
  }
  const badBranches = [
    'a..b', 'x.lock', 'feat/x.lock', 'a b', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a\u0001b', 'a\u007fb',
    '/x', 'x/', '.x', 'a/.b', 'x.', 'a//b', 'a@{b', '@', '', 'x'.repeat(256), undefined, 42,
  ];
  for (const b of badBranches) await rejects(gh.getBranchHead('acme', 'site', b), 400, 'Invalid branch name');
  const badShas = ['abc', 'A'.repeat(40), 'g'.repeat(40), `${SHA}0`, undefined, null];
  for (const s of badShas) {
    await rejects(gh.getTree('acme', 'site', s), 400, 'Invalid commit SHA');
    await rejects(gh.getBlob('acme', 'site', s), 400, 'Invalid commit SHA');
    await rejects(gh.getCommit('acme', 'site', s), 400, 'Invalid commit SHA');
  }
  await rejects(gh.updateRef('acme', 'site', 'main', 'z'.repeat(40)), 400, 'Invalid commit SHA');
  await rejects(gh.updateRef('../x', 'site', 'main', SHA), 400, 'Invalid owner');
  assert.equal(calls.length, 0);
});

test('invalid write inputs are rejected before any request', async () => {
  const { gh, calls } = client();
  await rejects(gh.createBlob('acme', 'site', Buffer.from('x')), 400, 'Invalid file content');
  await rejects(gh.createTree('acme', 'site', SHA, [{ path: 'a.txt' }]), 400, 'Invalid tree entries');
  await rejects(gh.createTree('acme', 'site', SHA, [{ path: 'a.txt', sha: 'nope' }]), 400, 'Invalid tree entries');
  await rejects(gh.createTree('acme', 'site', SHA, [{ path: '../etc/passwd', sha: null }]), 400, 'Invalid tree entries');
  await rejects(gh.createTree('acme', 'site', SHA, [{ path: '/abs', sha: null }]), 400, 'Invalid tree entries');
  await rejects(gh.createTree('acme', 'site', SHA, [{ path: 'a//b', sha: null }]), 400, 'Invalid tree entries');
  await rejects(gh.createTree('acme', 'site', 'nope', []), 400, 'Invalid commit SHA');
  await rejects(gh.createCommit('acme', 'site', { message: '  ', tree: SHA, parents: [] }), 400, 'Invalid commit message');
  await rejects(gh.createCommit('acme', 'site', { message: 'm', tree: SHA, parents: 'x' }), 400, 'Invalid parent commit SHA');
  await rejects(gh.createCommit('acme', 'site', { message: 'm', tree: SHA, parents: ['bad'] }), 400, 'Invalid parent commit SHA');
  assert.equal(calls.length, 0);
});

test('a name that is only valid as a fragment cannot escape the repo path', async () => {
  const { gh, calls } = client();
  await rejects(gh.getRepo('acme', '..%2F..'), 400, 'Invalid repository name');
  await rejects(gh.getBranchHead('acme', 'site', '../../user'), 400, 'Invalid branch name');
  assert.equal(calls.length, 0);
});
