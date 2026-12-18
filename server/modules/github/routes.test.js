// REST routes of the github module against the fake GitHub API (fake-api.js). Booted through test/helpers.js;
// the fake is installed as ctx.fetch after boot, which the module reads at call time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';
import { createFakeGitHub } from './fake-api.js';
import { keyBox } from '../ai/crypto.js';

const OWNER_TOKEN = 'ghp_' + 'a1'.repeat(18);
const EDITOR_TOKEN = 'github_pat_' + 'b2'.repeat(20);
const VIEWER_TOKEN = 'gho_' + 'c3'.repeat(18);
const UNKNOWN_TOKEN = 'ghp_' + 'd4'.repeat(18); // well formed, but GitHub does not accept it
const LINK = { owner: 'octocat', repo: 'hello', branch: 'main' };
const REPO_FILES = {
  'README.md': '# Hello\n\nA demo repo.\n',
  'src/app.js': 'one\ntwo\nthree\n',
  'docs/keep.txt': 'keep me\n',
};

// Boots an app wired to a fresh fake GitHub, with an Owner, an Editor, a Viewer and an outsider on one project.
async function setup(overrides = {}) {
  const gh = createFakeGitHub();
  gh.setToken(OWNER_TOKEN, 'octocat');
  gh.setToken(EDITOR_TOKEN, 'hubot');
  gh.setToken(VIEWER_TOKEN, 'monalisa');
  gh.addRepo('octocat', 'hello', { files: REPO_FILES });
  const t = await boot({ github: { clientId: '', clientSecret: '' }, ...overrides });
  t.ctx.fetch = gh.fetch;
  const db = t.ctx.db;
  const owner = makeUser(db, 'Ada');
  const editor = makeUser(db, 'Grace');
  const viewer = makeUser(db, 'Linus');
  const outsider = makeUser(db, 'Eve');
  const pid = makeProject(db, owner.user.id);
  addMember(db, pid, editor.user.id, 'Editor');
  addMember(db, pid, viewer.user.id, 'Viewer');
  return { t, gh, pid, owner, editor, viewer, outsider };
}

async function connect(t, user, token) {
  const r = await t.api('PUT', '/api/github/account', { token }, user.token);
  assert.equal(r.status, 200, JSON.stringify(r.data));
}

// Records every event the module publishes on the hub, without changing what is sent.
function captureEvents(t) {
  const seen = [];
  const publish = t.ctx.hub.publish;
  t.ctx.hub.publish = (topic, msg, except) => { seen.push({ topic, msg }); return publish(topic, msg, except); };
  return seen;
}

test('account: a good token connects, a bad one is refused, and the token never appears in a response', async () => {
  const { t, owner, editor } = await setup();
  try {
    const seen = [];
    const call = async (...args) => { const r = await t.api(...args); seen.push(JSON.stringify(r.data)); return r; };
    assert.deepEqual((await call('GET', '/api/github/account', undefined, owner.token)).data, { connected: false, login: null });
    assert.equal((await call('PUT', '/api/github/account', { token: 'not-a-token' }, owner.token)).status, 400);
    assert.equal((await call('PUT', '/api/github/account', { token: 'ghp_short' }, owner.token)).status, 400);
    assert.equal((await call('PUT', '/api/github/account', { token: 'xyz_' + 'e5'.repeat(20) }, owner.token)).status, 400);
    const rejected = await call('PUT', '/api/github/account', { token: UNKNOWN_TOKEN }, owner.token);
    assert.equal(rejected.status, 400, 'GitHub 401 must not reach the client as 401, or the app signs the user out');
    assert.match(rejected.data.error, /rejected/);

    const ok = await call('PUT', '/api/github/account', { token: OWNER_TOKEN }, owner.token);
    assert.deepEqual(ok.data, { connected: true, login: 'octocat' });
    assert.deepEqual((await call('GET', '/api/github/account', undefined, owner.token)).data, { connected: true, login: 'octocat' });
    assert.deepEqual((await call('GET', '/api/github/account', undefined, editor.token)).data, { connected: false, login: null });
    assert.equal((await call('GET', '/api/github/repos', undefined, owner.token)).data[0].name, 'hello');

    const row = t.ctx.db.prepare('SELECT enc_token FROM github_accounts WHERE user_id = ?').get(owner.user.id);
    assert.ok(!row.enc_token.includes(OWNER_TOKEN));
    assert.equal(keyBox(t.ctx.config.secretKey).open(row.enc_token), OWNER_TOKEN);
    assert.ok(seen.every((body) => !body.includes(OWNER_TOKEN)));

    assert.equal((await call('DELETE', '/api/github/account', undefined, owner.token)).data.ok, true);
    assert.equal((await call('GET', '/api/github/account', undefined, owner.token)).data.connected, false);
    assert.equal((await t.api('GET', '/api/github/account')).status, 401);
  } finally { await t.close(); }
});

test('link and import: an Admin links the repo and its files become the project files', async () => {
  const { t, gh, pid, owner, editor, viewer, outsider } = await setup();
  try {
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, editor.token)).status, 403);
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, viewer.token)).status, 403);
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, outsider.token)).status, 404);
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token)).status, 400, 'no GitHub account yet');

    await connect(t, owner, OWNER_TOKEN);
    const events = captureEvents(t);
    const linked = await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token);
    assert.equal(linked.status, 200, JSON.stringify(linked.data));
    assert.deepEqual(Object.fromEntries(await t.ctx.services.sync.getProjectFiles(pid)), REPO_FILES);

    const status = await t.api('GET', `/api/projects/${pid}/github`, undefined, viewer.token);
    assert.equal(status.status, 200);
    assert.equal(status.data.link.owner, 'octocat');
    assert.equal(status.data.link.repo, 'hello');
    assert.equal(status.data.link.branch, 'main');
    assert.equal(status.data.link.baseSha, gh.head('octocat', 'hello', 'main'));
    assert.deepEqual(status.data.changes, []);
    assert.deepEqual(events.filter((e) => e.topic === `project:${pid}`).map((e) => e.msg), [
      { t: 'project.github', projectId: pid, event: 'linked', by: owner.user.id, sha: null },
    ]);

    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token)).status, 409, 'already linked');
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, { ...LINK, branch: 'a..b' }, owner.token)).status, 400);
    assert.equal((await t.api('GET', `/api/projects/${pid}/github`, undefined, outsider.token)).status, 404);
  } finally { await t.close(); }
});

test('status and diff: edits show as changes, and the diff returns base and current text', async () => {
  const { t, pid, owner, viewer } = await setup();
  try {
    await connect(t, owner, OWNER_TOKEN);
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token)).status, 200);

    const sync = t.ctx.services.sync;
    await sync.writeFile(pid, 'README.md', '# Hello\n\nA demo repo, edited.\n');
    await sync.writeFile(pid, 'notes.md', 'new file\n');
    await sync.deleteFile(pid, 'docs/keep.txt');

    const status = await t.api('GET', `/api/projects/${pid}/github`, undefined, viewer.token);
    assert.deepEqual(status.data.changes, [
      { path: 'README.md', status: 'modified' },
      { path: 'docs/keep.txt', status: 'deleted' },
      { path: 'notes.md', status: 'added' },
    ]);

    // A viewer without an account reads the base with the linking user's token, while that user is still a member.
    const borrowed = await t.api('GET', `/api/projects/${pid}/github/diff?path=README.md`, undefined, viewer.token);
    assert.equal(borrowed.status, 200);
    assert.deepEqual(borrowed.data, { path: 'README.md', base: REPO_FILES['README.md'], current: '# Hello\n\nA demo repo, edited.\n' });
    await connect(t, viewer, VIEWER_TOKEN);
    const readme = await t.api('GET', `/api/projects/${pid}/github/diff?path=README.md`, undefined, viewer.token);
    assert.deepEqual(readme.data, { path: 'README.md', base: REPO_FILES['README.md'], current: '# Hello\n\nA demo repo, edited.\n' });
    assert.deepEqual((await t.api('GET', `/api/projects/${pid}/github/diff?path=notes.md`, undefined, viewer.token)).data,
      { path: 'notes.md', base: null, current: 'new file\n' });
    assert.deepEqual((await t.api('GET', `/api/projects/${pid}/github/diff?path=docs/keep.txt`, undefined, viewer.token)).data,
      { path: 'docs/keep.txt', base: 'keep me\n', current: null });
    assert.equal((await t.api('GET', `/api/projects/${pid}/github/diff?path=ghost.txt`, undefined, viewer.token)).status, 404);
    assert.equal((await t.api('GET', `/api/projects/${pid}/github/diff?path=../secret`, undefined, viewer.token)).status, 400);
  } finally { await t.close(); }
});

// Diff base reads borrow the linking user's token only while that user is a member with an account.
async function linkedWithEdit(t, pid, owner) {
  await connect(t, owner, OWNER_TOKEN);
  assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token)).status, 200);
  await t.ctx.services.sync.writeFile(pid, 'README.md', '# Hello\n\nA demo repo, edited.\n');
}

test('diff fallback: refused when the linking user lost their account, and when they left the project', async () => {
  const { t, pid, owner, viewer } = await setup();
  try {
    await linkedWithEdit(t, pid, owner);
    const diff = (path) => t.api('GET', `/api/projects/${pid}/github/diff?path=${path}`, undefined, viewer.token);
    assert.equal((await diff('README.md')).status, 200);

    t.ctx.db.prepare('DELETE FROM github_accounts WHERE user_id = ?').run(owner.user.id);
    const noAccount = await diff('README.md');
    assert.equal(noAccount.status, 400);
    assert.match(noAccount.data.error, /Connect your GitHub account/);
    // Added files need no base, so they still work without any token.
    await t.ctx.services.sync.writeFile(pid, 'notes.md', 'new file\n');
    assert.equal((await diff('notes.md')).status, 200);
  } finally { await t.close(); }
});

test('diff fallback: refused once the linking user is no longer a project member', async () => {
  const { t, pid, owner, viewer } = await setup();
  try {
    await linkedWithEdit(t, pid, owner);
    t.ctx.db.prepare('DELETE FROM members WHERE project_id = ? AND user_id = ?').run(pid, owner.user.id);
    const r = await t.api('GET', `/api/projects/${pid}/github/diff?path=README.md`, undefined, viewer.token);
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Connect your GitHub account/);
  } finally { await t.close(); }
});

test('rate limit: the 31st repo listing within a minute gets 429', async () => {
  const { t, owner } = await setup();
  try {
    await connect(t, owner, OWNER_TOKEN);
    for (let i = 0; i < 30; i++) assert.equal((await t.api('GET', '/api/github/repos', undefined, owner.token)).status, 200);
    assert.equal((await t.api('GET', '/api/github/repos', undefined, owner.token)).status, 429);
  } finally { await t.close(); }
});

test('rate limit: the 31st OAuth start within a minute gets 429', async () => {
  const { t, owner } = await setup({ publicUrl: 'https://kiln.test', github: { clientId: 'gh-client', clientSecret: 'gh-secret' } });
  try {
    for (let i = 0; i < 30; i++) assert.equal((await t.api('GET', '/api/github/oauth/start', undefined, owner.token)).status, 200);
    assert.equal((await t.api('GET', '/api/github/oauth/start', undefined, owner.token)).status, 429);
  } finally { await t.close(); }
});

test('commit: an Editor commits as their own GitHub account; a Viewer cannot', async () => {
  const { t, gh, pid, owner, editor, viewer, outsider } = await setup();
  try {
    await connect(t, owner, OWNER_TOKEN);
    await connect(t, editor, EDITOR_TOKEN);
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token)).status, 200);
    await t.ctx.services.sync.writeFile(pid, 'README.md', '# Hello\n\nEdited in Kiln.\n');

    const msg = { message: 'Edit README' };
    assert.equal((await t.api('POST', `/api/projects/${pid}/github/commit`, msg, viewer.token)).status, 403);
    assert.equal((await t.api('POST', `/api/projects/${pid}/github/commit`, msg, outsider.token)).status, 404);
    assert.equal((await t.api('POST', `/api/projects/${pid}/github/commit`, { message: '   ' }, editor.token)).status, 400);

    const events = captureEvents(t);
    const out = await t.api('POST', `/api/projects/${pid}/github/commit`, msg, editor.token);
    assert.equal(out.status, 200, JSON.stringify(out.data));
    const head = gh.head('octocat', 'hello', 'main');
    assert.equal(out.data.sha, head);
    assert.equal(gh.repos.get('octocat/hello').objects.get(head).author, 'hubot');
    assert.equal(gh.files('octocat', 'hello', 'main').get('README.md'), '# Hello\n\nEdited in Kiln.\n');
    assert.ok(events.some((e) => e.msg.t === 'project.github' && e.msg.event === 'committed' && e.msg.by === editor.user.id && e.msg.sha === head));

    const status = await t.api('GET', `/api/projects/${pid}/github`, undefined, viewer.token);
    assert.deepEqual(status.data.changes, []);
    assert.equal(status.data.link.baseSha, head);
  } finally { await t.close(); }
});

// Git mode of a path at the branch head, read from the fake's object store.
function modeOf(gh, path) {
  const repo = gh.repos.get('octocat/hello');
  let tree = repo.objects.get(repo.refs.get('main')).tree;
  const parts = path.split('/');
  for (let i = 0; i < parts.length; i++) {
    const e = repo.objects.get(tree).entries.find((x) => x.name === parts[i]);
    if (!e) return null;
    if (i === parts.length - 1) return e.mode;
    tree = e.sha;
  }
  return null;
}

test('commit keeps the remote file mode, so an executable stays executable', async () => {
  const { t, gh, pid, owner } = await setup();
  try {
    await connect(t, owner, OWNER_TOKEN);
    // A teammate marks src/app.js executable on GitHub.
    const git = (method, path, body) => gh.fetch(`https://api.github.com${path}`, {
      method, headers: { authorization: 'Bearer ' + OWNER_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }).then((r) => r.json());
    const head = gh.head('octocat', 'hello', 'main');
    const base = gh.repos.get('octocat/hello').objects.get(head).tree;
    const blob = (await git('POST', '/repos/octocat/hello/git/blobs', { content: REPO_FILES['src/app.js'], encoding: 'utf-8' })).sha;
    const tree = (await git('POST', '/repos/octocat/hello/git/trees', { base_tree: base, tree: [{ path: 'src/app.js', mode: '100755', type: 'blob', sha: blob }] })).sha;
    const commit = (await git('POST', '/repos/octocat/hello/git/commits', { message: 'exec', tree, parents: [head] })).sha;
    await git('PATCH', '/repos/octocat/hello/git/refs/heads/main', { sha: commit, force: false });
    assert.equal(modeOf(gh, 'src/app.js'), '100755');

    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token)).status, 200);
    await t.ctx.services.sync.writeFile(pid, 'src/app.js', 'one\nTWO\nthree\n');
    const out = await t.api('POST', `/api/projects/${pid}/github/commit`, { message: 'edit app' }, owner.token);
    assert.equal(out.status, 200, JSON.stringify(out.data));
    assert.equal(modeOf(gh, 'src/app.js'), '100755');
    assert.equal(gh.files('octocat', 'hello', 'main').get('src/app.js'), 'one\nTWO\nthree\n');
  } finally { await t.close(); }
});

test('teammate push: commit is refused until the project pulls; pull merges, then the commit lands', async () => {
  const { t, gh, pid, owner } = await setup();
  try {
    await connect(t, owner, OWNER_TOKEN);
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token)).status, 200);
    await t.ctx.services.sync.writeFile(pid, 'README.md', '# Hello\n\nA demo repo, edited here.\n');
    gh.push('octocat', 'hello', 'main', { 'src/app.js': 'one\nTWO\nthree\n' }, 'Teammate change', 'teammate');

    const refused = await t.api('POST', `/api/projects/${pid}/github/commit`, { message: 'Local edit' }, owner.token);
    assert.equal(refused.status, 409);
    assert.match(refused.data.error, /Pull first/);

    const pulled = await t.api('POST', `/api/projects/${pid}/github/pull`, undefined, owner.token);
    assert.equal(pulled.status, 200, JSON.stringify(pulled.data));
    assert.deepEqual(pulled.data.updated, ['src/app.js']);
    assert.deepEqual(pulled.data.conflicts, []);
    const files = Object.fromEntries(await t.ctx.services.sync.getProjectFiles(pid));
    assert.equal(files['src/app.js'], 'one\nTWO\nthree\n');
    assert.equal(files['README.md'], '# Hello\n\nA demo repo, edited here.\n');

    const committed = await t.api('POST', `/api/projects/${pid}/github/commit`, { message: 'Local edit' }, owner.token);
    assert.equal(committed.status, 200, JSON.stringify(committed.data));
    assert.equal(gh.files('octocat', 'hello', 'main').get('src/app.js'), 'one\nTWO\nthree\n');
    assert.equal(gh.files('octocat', 'hello', 'main').get('README.md'), '# Hello\n\nA demo repo, edited here.\n');
  } finally { await t.close(); }
});

test('pull: text typed while the pull fetches remote files is kept, and the pull is refused so it can run again', async () => {
  const { t, gh, pid, owner } = await setup();
  try {
    await connect(t, owner, OWNER_TOKEN);
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token)).status, 200);
    gh.push('octocat', 'hello', 'main', { 'README.md': '# Hello\n\nremote change\n' });
    const sync = t.ctx.services.sync;
    const origFetch = t.ctx.fetch;
    let typed = false;
    t.ctx.fetch = async (url, init) => {
      // The user types into README.md while the pull reads the remote blob.
      if (!typed && String(url).includes('/git/blobs/')) {
        typed = true;
        const doc = await sync.getDoc(`project:${pid}`);
        doc.transact(() => doc.getMap('files').get('README.md').insert(0, 'TYPED-DURING-PULL '), 'client');
      }
      return origFetch(url, init);
    };
    const p = await t.api('POST', `/api/projects/${pid}/github/pull`, undefined, owner.token);
    t.ctx.fetch = origFetch;
    assert.equal(p.status, 409, JSON.stringify(p.data));
    assert.equal((await sync.getProjectFiles(pid)).get('README.md'), 'TYPED-DURING-PULL # Hello\n\nA demo repo.\n');

    const again = await t.api('POST', `/api/projects/${pid}/github/pull`, undefined, owner.token);
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.deepEqual(again.data.conflicts, []);
    assert.equal((await sync.getProjectFiles(pid)).get('README.md'), 'TYPED-DURING-PULL # Hello\n\nremote change\n');
  } finally { await t.close(); }
});

test('pull: the same line changed on both sides becomes a conflict with markers in the file', async () => {
  const { t, gh, pid, owner } = await setup();
  try {
    await connect(t, owner, OWNER_TOKEN);
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token)).status, 200);
    await t.ctx.services.sync.writeFile(pid, 'README.md', '# Hello\n\nA demo repo, edited here.\n');
    gh.push('octocat', 'hello', 'main', { 'README.md': '# Hello\n\nA demo repo, edited there.\n' }, 'Teammate README');

    const pulled = await t.api('POST', `/api/projects/${pid}/github/pull`, undefined, owner.token);
    assert.equal(pulled.status, 200, JSON.stringify(pulled.data));
    assert.deepEqual(pulled.data.conflicts, ['README.md']);
    const readme = Object.fromEntries(await t.ctx.services.sync.getProjectFiles(pid))['README.md'];
    assert.match(readme, /<<<<<<< Kiln/);
    assert.match(readme, />>>>>>> GitHub/);
  } finally { await t.close(); }
});

test('unlink: an Admin removes the link, the files stay, and a second unlink is 404', async () => {
  const { t, pid, owner, editor, viewer, outsider } = await setup();
  try {
    await connect(t, owner, OWNER_TOKEN);
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token)).status, 200);

    assert.equal((await t.api('DELETE', `/api/projects/${pid}/github`, undefined, editor.token)).status, 403);
    assert.equal((await t.api('DELETE', `/api/projects/${pid}/github`, undefined, viewer.token)).status, 403);
    assert.equal((await t.api('DELETE', `/api/projects/${pid}/github`, undefined, outsider.token)).status, 404);

    const events = captureEvents(t);
    assert.deepEqual((await t.api('DELETE', `/api/projects/${pid}/github`, undefined, owner.token)).data, { ok: true });
    assert.ok(events.some((e) => e.msg.t === 'project.github' && e.msg.event === 'unlinked'));

    assert.equal((await t.api('GET', `/api/projects/${pid}/github`, undefined, viewer.token)).data.link, null);
    assert.ok((await t.ctx.services.sync.getProjectFiles(pid)).has('src/app.js'));
    assert.equal((await t.api('DELETE', `/api/projects/${pid}/github`, undefined, owner.token)).status, 404);
  } finally { await t.close(); }
});

test('revoked token: a GitHub 401 comes back as 400 so the user stays signed in to Kiln', async () => {
  const { t, gh, pid, owner } = await setup();
  try {
    await connect(t, owner, OWNER_TOKEN);
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token)).status, 200);
    await t.ctx.services.sync.writeFile(pid, 'README.md', 'changed\n');
    gh.revoke(OWNER_TOKEN);
    const r = await t.api('POST', `/api/projects/${pid}/github/commit`, { message: 'Edit' }, owner.token);
    assert.equal(r.status, 400);
    assert.match(r.data.error, /rejected/);
    assert.equal((await t.api('GET', '/api/github/account', undefined, owner.token)).status, 200);
  } finally { await t.close(); }
});

test('rate limit: the 11th link, commit or pull within a minute gets 429', async () => {
  const { t, pid, owner } = await setup();
  try {
    await connect(t, owner, OWNER_TOKEN);
    assert.equal((await t.api('PUT', `/api/projects/${pid}/github`, LINK, owner.token)).status, 200);
    for (let i = 0; i < 9; i++) assert.equal((await t.api('POST', `/api/projects/${pid}/github/pull`, undefined, owner.token)).status, 200);
    const r = await t.api('POST', `/api/projects/${pid}/github/pull`, undefined, owner.token);
    assert.equal(r.status, 429);
  } finally { await t.close(); }
});

test('OAuth connect: the state is single use and bound to the browser that started it', async () => {
  const { t, gh, owner } = await setup({ publicUrl: 'https://kiln.test', github: { clientId: 'gh-client', clientSecret: 'gh-secret' } });
  try {
    t.ctx.fetch = gh.fetch;
    const start = async () => {
      const r = await fetch(`${t.base}/api/github/oauth/start`, { headers: { authorization: `Bearer ${owner.token}` } });
      const { url } = await r.json();
      const u = new URL(url);
      return { url: u, state: u.searchParams.get('state'), cookie: r.headers.getSetCookie()[0].split(';')[0] };
    };
    const callback = (params, cookie) => fetch(`${t.base}/api/github/oauth/callback?${new URLSearchParams(params)}`, {
      redirect: 'manual', headers: cookie ? { cookie } : {},
    });
    const location = (r) => new URL(r.headers.get('location'));

    const s = await start();
    assert.equal(s.url.origin + s.url.pathname, 'https://github.com/login/oauth/authorize');
    assert.equal(s.url.searchParams.get('scope'), 'repo');
    assert.equal(s.url.searchParams.get('redirect_uri'), 'https://kiln.test/api/github/oauth/callback');
    assert.ok(s.state.length >= 30);

    gh.authorizeCode('good-code', 'octocat');
    const ok = await callback({ code: 'good-code', state: s.state }, s.cookie);
    assert.equal(ok.status, 302);
    assert.equal(location(ok).href, 'https://kiln.test/#scm');
    assert.deepEqual((await t.api('GET', '/api/github/account', undefined, owner.token)).data, { connected: true, login: 'octocat' });

    const replay = await callback({ code: 'good-code', state: s.state }, s.cookie);
    assert.equal(location(replay).hash, '#scm&github_error=state');

    const forged = await start();
    gh.authorizeCode('other-code', 'octocat');
    assert.equal(location(await callback({ code: 'other-code', state: forged.state }, null)).hash, '#scm&github_error=state');
    const again = await start();
    assert.equal(location(await callback({ code: 'x', state: again.state, error: 'access_denied' }, again.cookie)).hash, '#scm&github_error=denied');
    const bad = await start();
    assert.equal(location(await callback({ code: 'never-authorized', state: bad.state }, bad.cookie)).hash, '#scm&github_error=provider_error');
  } finally { await t.close(); }
});

test('OAuth routes are absent when GITHUB_CLIENT_ID is not set', async () => {
  const { t, owner } = await setup();
  try {
    assert.equal((await t.api('GET', '/api/github/oauth/start', undefined, owner.token)).status, 404);
  } finally { await t.close(); }
});
