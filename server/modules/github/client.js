// GitHub REST client for the sync engine. Names are validated before they reach a URL, and GitHub failures
// become HttpError without ever echoing the token.
import { createHash } from 'node:crypto';
import { HttpError } from '../../lib/http.js';

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const TIMEOUT_MS = 20_000;
const MAX_BRANCH_PAGES = 50; // 5000 branches; past that the import is refused rather than silently truncated

const bad = (what) => new HttpError(400, `Invalid ${what}`);
const isSha = (v) => typeof v === 'string' && SHA_RE.test(v);

// git check-ref-format rules for a branch name.
function validBranch(b) {
  if (typeof b !== 'string' || b.length < 1 || b.length > 255) return false;
  if (/[\x00-\x20\x7f~^:?*\[\\]/.test(b) || b.includes('..') || b.includes('//') || b.includes('@{')) return false;
  if (b === '@' || b.startsWith('/') || b.endsWith('/') || b.endsWith('.')) return false;
  return b.split('/').every((s) => !s.startsWith('.') && !s.endsWith('.lock'));
}

const refPath = (branch) => {
  if (!validBranch(branch)) throw bad('branch name');
  return branch.split('/').map(encodeURIComponent).join('/');
};

function repoPath(owner, repo) {
  if (typeof owner !== 'string' || !OWNER_RE.test(owner)) throw bad('owner');
  if (typeof repo !== 'string' || !REPO_RE.test(repo) || repo === '.' || repo === '..') throw bad('repository name');
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

const checkSha = (sha) => {
  if (!isSha(sha)) throw bad('commit SHA');
  return sha;
};

// Paths go in a JSON body, so only reject what would escape the tree or is malformed.
const validPath = (p) => typeof p === 'string' && p.length > 0 && p.length <= 4096 && !p.includes('\0') &&
  !p.startsWith('/') && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');

const validEntry = (e) => e && typeof e === 'object' && validPath(e.path) && (e.sha === null || isSha(e.sha))
  && (e.mode === undefined || /^(100644|100755|120000)$/.test(e.mode));

const toRepo = (d) => ({ owner: d.owner.login, name: d.name, private: d.private, defaultBranch: d.default_branch });

// Exported so the engine can compare file contents with the shas GitHub reports.
export function gitBlobSha(text) {
  if (typeof text !== 'string') throw new TypeError('gitBlobSha expects a string');
  const body = Buffer.from(text, 'utf8');
  return createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex');
}

function failure(r, data) {
  const status = r.status;
  if (status === 401) return new HttpError(401, 'GitHub token is invalid or expired');
  if ((status === 403 || status === 429) && r.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(r.headers.get('x-ratelimit-reset'));
    const when = reset > 0 ? new Date(reset * 1000).toISOString() : 'later';
    return new HttpError(429, `GitHub rate limit reached. It resets at ${when}.`);
  }
  // Secondary rate limits: 429, or 403 with retry-after.
  if (status === 429 || (status === 403 && r.headers.get('retry-after'))) return new HttpError(429, `GitHub is rate limiting requests. Try again in ${Number(r.headers.get('retry-after')) || 60} seconds.`);
  if (status === 403) return new HttpError(403, 'GitHub token lacks access to this repository');
  if (status === 404) return new HttpError(404, 'Not found on GitHub (check the repo name and token access)');
  const message = typeof data?.message === 'string' ? data.message.slice(0, 200) : '';
  return new HttpError(502, message || `GitHub returned HTTP ${status}`);
}

export function createGitHub({ token, fetch = globalThis.fetch, apiBase = 'https://api.github.com' } = {}) {
  const base = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Kiln',
  };

  // overrides: { [status]: HttpError } replaces the generic mapping for that status.
  async function request(method, path, body, overrides = {}) {
    const init = { method, headers: { ...base }, signal: AbortSignal.timeout(TIMEOUT_MS) };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let r;
    try {
      r = await fetch(apiBase + path, init);
    } catch {
      throw new HttpError(502, 'Could not reach GitHub');
    }
    const data = await r.json().catch(() => null);
    if (!r.ok) throw overrides[r.status] ?? failure(r, data);
    if (data === null) throw new HttpError(502, 'GitHub returned an unexpected response');
    return { data, headers: r.headers };
  }

  return {
    async me() {
      const { data, headers } = await request('GET', '/user');
      const scopes = (headers.get('x-oauth-scopes') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      return { login: data.login, scopes };
    },

    async getRepo(owner, repo) {
      const { data } = await request('GET', repoPath(owner, repo));
      return toRepo(data);
    },

    async listRepos({ page = 1 } = {}) {
      if (!Number.isInteger(page) || page < 1) throw bad('page');
      const { data } = await request('GET', `/user/repos?per_page=100&page=${page}&sort=updated`);
      return data.map(toRepo);
    },

    async listBranches(owner, repo) {
      const root = `${repoPath(owner, repo)}/branches?per_page=100`;
      const out = [];
      for (let page = 1; page <= MAX_BRANCH_PAGES; page++) {
        const { data } = await request('GET', `${root}&page=${page}`);
        out.push(...data.map((b) => ({ name: b.name, sha: b.commit.sha })));
        if (data.length < 100) return out;
      }
      throw new HttpError(413, 'Repository has too many branches to list');
    },

    async getBranchHead(owner, repo, branch) {
      const { data } = await request('GET', `${repoPath(owner, repo)}/git/ref/heads/${refPath(branch)}`);
      if (!data.object) throw new HttpError(404, `Branch ${branch} was not found on GitHub`); // GitHub lists the refs that start with the name
      return data.object.sha;
    },

    async getTree(owner, repo, sha) {
      const { data } = await request('GET', `${repoPath(owner, repo)}/git/trees/${checkSha(sha)}?recursive=1`);
      if (data.truncated) throw new HttpError(413, 'Repository is too large to import');
      return data.tree.filter((e) => e.type === 'blob').map((e) => ({ path: e.path, mode: e.mode, sha: e.sha, size: e.size, type: 'blob' }));
    },

    async getBlob(owner, repo, sha) {
      const { data } = await request('GET', `${repoPath(owner, repo)}/git/blobs/${checkSha(sha)}`);
      if (data.encoding === 'base64') return Buffer.from(data.content, 'base64');
      if (data.encoding === 'utf-8') return Buffer.from(data.content, 'utf8');
      throw new HttpError(502, 'GitHub returned an unknown blob encoding');
    },

    async getCommit(owner, repo, sha) {
      const { data } = await request('GET', `${repoPath(owner, repo)}/git/commits/${checkSha(sha)}`);
      return { sha: data.sha, tree: data.tree.sha, parents: data.parents.map((p) => p.sha) };
    },

    async createBlob(owner, repo, content) {
      const root = repoPath(owner, repo);
      if (typeof content !== 'string') throw bad('file content');
      const { data } = await request('POST', `${root}/git/blobs`, { content, encoding: 'utf-8' });
      return data.sha;
    },

    // entries: [{ path, sha, mode? }]; sha null removes the path from baseTree. mode defaults to 100644 (keep exec bits and symlinks by passing the remote mode).
    async createTree(owner, repo, baseTree, entries) {
      const root = repoPath(owner, repo);
      checkSha(baseTree);
      if (!Array.isArray(entries) || !entries.every(validEntry)) throw bad('tree entries');
      const tree = entries.map((e) => ({ path: e.path, mode: e.mode ?? '100644', type: 'blob', sha: e.sha }));
      const { data } = await request('POST', `${root}/git/trees`, { base_tree: baseTree, tree });
      return data.sha;
    },

    async createCommit(owner, repo, { message, tree, parents }) {
      const root = repoPath(owner, repo);
      if (typeof message !== 'string' || !message.trim()) throw bad('commit message');
      checkSha(tree);
      if (!Array.isArray(parents) || !parents.every(isSha)) throw bad('parent commit SHA');
      const { data } = await request('POST', `${root}/git/commits`, { message, tree, parents });
      return data.sha;
    },

    // No force: a branch that moved on the remote is refused with 409 so the caller pulls first.
    async updateRef(owner, repo, branch, sha) {
      const path = `${repoPath(owner, repo)}/git/refs/heads/${refPath(branch)}`;
      checkSha(sha);
      const conflict = new HttpError(409, 'GitHub has new commits on this branch. Pull first.');
      await request('PATCH', path, { sha, force: false }, { 422: conflict });
    },
  };
}
