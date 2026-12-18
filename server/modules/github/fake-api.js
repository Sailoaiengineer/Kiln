// Fake GitHub for tests: pass `fake.fetch` as ctx.fetch (or the fetch option of createGitHub).
// It answers the REST endpoints client.js calls, over an in-memory git object store that hashes objects the way git does,
// so a blob sha here equals gitBlobSha(text). Ref updates are fast-forward only, as on GitHub (422 otherwise).
import { createHash, randomBytes } from 'node:crypto';

const API = 'https://api.github.com';
const OAUTH_TOKEN = 'https://github.com/login/oauth/access_token';

const hashOf = (type, data) => createHash('sha1').update(`${type} ${data.length}\0`).update(data).digest('hex');
const sortKey = (e) => (e.type === 'tree' ? e.name + '/' : e.name); // git sorts directories as if they ended in '/'

function storeBlob(repo, data) {
  const sha = hashOf('blob', data);
  repo.objects.set(sha, { type: 'blob', data });
  return sha;
}

function storeTree(repo, entries) {
  const sorted = [...entries].sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  const data = Buffer.concat(sorted.map((e) => Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.sha, 'hex')])));
  const sha = hashOf('tree', data);
  repo.objects.set(sha, { type: 'tree', entries: sorted });
  return sha;
}

function storeCommit(repo, { tree, parents, message, who }) {
  const ts = `${Math.floor(Date.now() / 1000)} +0000`;
  const sig = `${who.login} <${who.login}@users.noreply.github.com> ${ts}`;
  const data = Buffer.from(`tree ${tree}\n${parents.map((p) => `parent ${p}\n`).join('')}author ${sig}\ncommitter ${sig}\n\n${message}\n`);
  const sha = hashOf('commit', data);
  repo.objects.set(sha, { type: 'commit', tree, parents, message, author: who.login });
  return sha;
}

// Every blob and tree under a tree sha, as GitHub's recursive tree listing (paths relative to the root).
function listTree(repo, treeSha, prefix = '', out = []) {
  const obj = repo.objects.get(treeSha);
  if (obj?.type !== 'tree') return out;
  for (const e of obj.entries) {
    const path = prefix + e.name;
    if (e.type === 'tree') { out.push({ path, mode: '040000', type: 'tree', sha: e.sha }); listTree(repo, e.sha, path + '/', out); }
    else out.push({ path, mode: e.mode, type: 'blob', sha: e.sha, size: repo.objects.get(e.sha).data.length });
  }
  return out;
}

// Blob files of a tree as Map path -> { mode, sha }.
const blobsOf = (repo, treeSha) => new Map(listTree(repo, treeSha).filter((e) => e.type === 'blob').map((e) => [e.path, { mode: e.mode, sha: e.sha }]));

// Nested tree objects for a flat Map path -> { mode, sha }. Returns the root tree sha.
function buildTree(repo, files) {
  const direct = [];
  const dirs = new Map();
  for (const [path, f] of files) {
    const i = path.indexOf('/');
    if (i < 0) direct.push({ name: path, mode: f.mode, sha: f.sha, type: 'blob' });
    else {
      const d = path.slice(0, i);
      if (!dirs.has(d)) dirs.set(d, new Map());
      dirs.get(d).set(path.slice(i + 1), f);
    }
  }
  for (const [d, sub] of dirs) direct.push({ name: d, mode: '40000', sha: buildTree(repo, sub), type: 'tree' });
  return storeTree(repo, direct);
}

const isAncestor = (repo, ancestor, descendant) => {
  const seen = new Set();
  const stack = [descendant];
  while (stack.length) {
    const sha = stack.pop();
    if (sha === ancestor) return true;
    if (seen.has(sha)) continue;
    seen.add(sha);
    stack.push(...(repo.objects.get(sha)?.parents ?? []));
  }
  return false;
};

const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const repoView = (r) => ({ name: r.name, full_name: `${r.owner}/${r.name}`, owner: { login: r.owner }, private: r.private, default_branch: r.defaultBranch });

export function createFakeGitHub() {
  const tokens = new Map(); // token -> { login, write }
  const oauthCodes = new Map(); // code -> login; single use, like GitHub
  const repos = new Map(); // 'owner/name' -> { owner, name, private, defaultBranch, objects: Map, refs: Map branch -> commit sha }
  const requests = []; // { method, path } for every call, so tests can check what was sent
  const who = (token) => tokens.get(token);

  // Creates a repo whose default branch starts with one commit holding `files` (path -> text).
  function addRepo(owner, name, { branch = 'main', files = {}, isPrivate = false } = {}) {
    const repo = { owner, name, private: isPrivate, defaultBranch: branch, objects: new Map(), refs: new Map() };
    repos.set(`${owner}/${name}`, repo);
    const entries = new Map(Object.entries(files).map(([p, text]) => [p, { mode: '100644', sha: storeBlob(repo, Buffer.from(text, 'utf8')) }]));
    const tree = buildTree(repo, entries);
    repo.refs.set(branch, storeCommit(repo, { tree, parents: [], message: 'Initial commit', who: { login: owner } }));
    return repoView(repo);
  }

  const must = (owner, name) => {
    const repo = repos.get(`${owner}/${name}`);
    if (!repo) throw Object.assign(new Error('Not Found'), { status: 404 });
    return repo;
  };

  // A commit made outside Kiln (a teammate pushing). changes: { path: text | null (delete) }.
  function push(owner, name, branch, changes, message = 'Teammate commit', login = 'teammate') {
    const repo = must(owner, name);
    const parent = repo.refs.get(branch);
    if (!parent) throw new Error(`no branch ${branch}`);
    const files = blobsOf(repo, repo.objects.get(parent).tree);
    for (const [path, text] of Object.entries(changes)) {
      if (text === null) files.delete(path);
      else files.set(path, { mode: '100644', sha: storeBlob(repo, Buffer.from(text, 'utf8')) });
    }
    const sha = storeCommit(repo, { tree: buildTree(repo, files), parents: [parent], message, who: { login } });
    repo.refs.set(branch, sha);
    return sha;
  }

  // Current text of every blob on a branch, as Map path -> text.
  function files(owner, name, branch) {
    const repo = must(owner, name);
    const head = repo.refs.get(branch);
    const out = new Map();
    for (const [path, f] of head ? blobsOf(repo, repo.objects.get(head).tree) : []) out.set(path, repo.objects.get(f.sha).data.toString('utf8'));
    return out;
  }

  const head = (owner, name, branch) => must(owner, name).refs.get(branch) ?? null;

  function setToken(token, login, { write = true } = {}) {
    tokens.set(token, { login, write });
  }

  // A token GitHub no longer accepts (revoked or expired): every call with it answers 401.
  function revoke(token) {
    tokens.delete(token);
  }

  // Makes the next code exchange at github.com/login/oauth/access_token succeed for `login`.
  function authorizeCode(code, login) {
    oauthCodes.set(code, login);
  }

  function route(method, url, init, body) {
    const path = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const writes = method !== 'GET';
    const token = who(new Headers(init.headers ?? {}).get('authorization')?.replace(/^Bearer /, ''));
    if (!token) return json(401, { message: 'Bad credentials' });
    if (writes && !token.write) return json(403, { message: 'Resource not accessible by personal access token' });

    if (method === 'GET' && path.join('/') === 'user') return json(200, { login: token.login, name: token.login, id: 1 });
    if (method === 'GET' && path.join('/') === 'user/repos') {
      const page = Math.max(1, Number(url.searchParams.get('page') ?? 1));
      const per = Math.min(100, Math.max(1, Number(url.searchParams.get('per_page') ?? 30)));
      const all = [...repos.values()].sort((a, b) => `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`));
      return json(200, all.slice((page - 1) * per, page * per).map(repoView));
    }
    if (path[0] !== 'repos' || path.length < 3) return json(404, { message: 'Not Found' });

    const repo = repos.get(`${path[1]}/${path[2]}`);
    if (!repo) return json(404, { message: 'Not Found' });
    const rest = path.slice(3);
    const k = rest.join('/');

    if (method === 'GET' && k === '') return json(200, repoView(repo));
    if (method === 'GET' && k === 'branches') return json(200, [...repo.refs].map(([name, sha]) => ({ name, commit: { sha } })));
    if (method === 'GET' && rest[0] === 'git' && rest[1] === 'ref') {
      const ref = rest.slice(2).join('/');
      if (!ref.startsWith('heads/') || !repo.refs.has(ref.slice(6))) return json(404, { message: 'Not Found' });
      return json(200, { ref: `refs/${ref}`, object: { sha: repo.refs.get(ref.slice(6)), type: 'commit' } });
    }
    if (method === 'PATCH' && rest[0] === 'git' && rest[1] === 'refs') {
      const ref = rest.slice(2).join('/');
      if (!ref.startsWith('heads/')) return json(404, { message: 'Not Found' });
      const branch = ref.slice(6);
      const current = repo.refs.get(branch);
      if (!current) return json(404, { message: 'Not Found' });
      if (!repo.objects.get(body.sha)) return json(422, { message: 'Object does not exist' });
      if (body.force !== true && !isAncestor(repo, current, body.sha)) return json(422, { message: 'Update is not a fast forward' });
      repo.refs.set(branch, body.sha);
      return json(200, { ref: `refs/${ref}`, object: { sha: body.sha, type: 'commit' } });
    }
    if (method === 'GET' && rest[0] === 'git' && rest[1] === 'trees') {
      const tree = rest[2];
      if (repo.objects.get(tree)?.type !== 'tree') return json(404, { message: 'Not Found' });
      return json(200, { sha: tree, tree: listTree(repo, tree), truncated: false });
    }
    if (method === 'GET' && rest[0] === 'git' && rest[1] === 'blobs') {
      const obj = repo.objects.get(rest[2]);
      if (obj?.type !== 'blob') return json(404, { message: 'Not Found' });
      return json(200, { sha: rest[2], size: obj.data.length, encoding: 'base64', content: obj.data.toString('base64') });
    }
    if (method === 'POST' && rest[0] === 'git' && rest[1] === 'blobs') {
      if (typeof body.content !== 'string') return json(422, { message: 'content is required' });
      const data = Buffer.from(body.content, body.encoding === 'base64' ? 'base64' : 'utf8');
      return json(201, { sha: storeBlob(repo, data), url: `${API}/repos/${repo.owner}/${repo.name}/git/blobs` });
    }
    if (method === 'POST' && rest[0] === 'git' && rest[1] === 'trees') {
      const files = body.base_tree ? blobsOf(repo, body.base_tree) : new Map();
      if (body.base_tree && repo.objects.get(body.base_tree)?.type !== 'tree') return json(422, { message: 'base_tree does not exist' });
      for (const e of body.tree ?? []) {
        if (e.sha === null) { files.delete(e.path); continue; }
        if (repo.objects.get(e.sha)?.type !== 'blob') return json(422, { message: `blob ${e.sha} does not exist` });
        files.set(e.path, { mode: e.mode ?? '100644', sha: e.sha });
      }
      return json(201, { sha: buildTree(repo, files) });
    }
    if (method === 'GET' && rest[0] === 'git' && rest[1] === 'commits') {
      const c = repo.objects.get(rest[2]);
      if (c?.type !== 'commit') return json(404, { message: 'Not Found' });
      return json(200, { sha: rest[2], tree: { sha: c.tree }, parents: c.parents.map((sha) => ({ sha })), message: c.message });
    }
    if (method === 'POST' && rest[0] === 'git' && rest[1] === 'commits') {
      if (repo.objects.get(body.tree)?.type !== 'tree') return json(422, { message: 'tree does not exist' });
      const parents = body.parents ?? [];
      if (!parents.every((p) => repo.objects.get(p)?.type === 'commit')) return json(422, { message: 'parent does not exist' });
      return json(201, { sha: storeCommit(repo, { tree: body.tree, parents, message: body.message, who: token }) });
    }
    return json(404, { message: 'Not Found' });
  }

  async function fetch(input, init = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = (init.method ?? 'GET').toUpperCase();
    if (url.href === OAUTH_TOKEN && method === 'POST') {
      const code = new URLSearchParams(String(init.body ?? '')).get('code');
      const login = oauthCodes.get(code);
      oauthCodes.delete(code); // codes are single use
      if (!login) return json(200, { error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' });
      const token = 'gho_' + randomBytes(20).toString('hex');
      setToken(token, login);
      return json(200, { access_token: token, token_type: 'bearer', scope: 'repo' });
    }
    if (url.origin !== API) throw new TypeError(`fake GitHub: unexpected request to ${url.origin}`);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : {};
    requests.push({ method, path: url.pathname + url.search });
    return route(method, url, init, body);
  }

  return { fetch, setToken, revoke, authorizeCode, addRepo, push, files, head, repos, requests };
}
