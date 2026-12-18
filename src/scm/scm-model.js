// Pure helpers for the Source control UI. No DOM and no Monaco, so node:test can run them.
// Server contract: docs/V3-PLAN.md, Group 1.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const RANK = { Viewer: 0, Editor: 1, Admin: 2, Owner: 3 };
// True when a project role reaches the minimum role (Owner > Admin > Editor > Viewer).
export const hasRole = (role, min) => (RANK[role] ?? -1) >= RANK[min];

const STATUS = {
  added: { letter: 'A', label: 'Added', cls: 'A' },
  modified: { letter: 'M', label: 'Modified', cls: 'M' },
  deleted: { letter: 'D', label: 'Deleted', cls: 'D' },
};
// Badge for a change status from GET .../github `changes`. Unknown statuses get a neutral badge.
export const statusBadge = (status) => (Object.hasOwn(STATUS, status) ? STATUS[status] : { letter: '?', label: 'Changed', cls: '' });

// Changes sorted by path, so folders stay together and file2 sorts before file10.
export const sortChanges = (changes) => [...changes].sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));

export function summarize(changes) {
  const out = { added: 0, modified: 0, deleted: 0 };
  for (const c of changes) if (Object.hasOwn(out, c.status)) out[c.status]++;
  return { ...out, total: changes.length };
}

// Same extension map as src/editor.js. That module imports Monaco, so the tests cannot import it.
const LANG = new Map(Object.entries({ js: 'javascript', mjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', rs: 'rust', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', go: 'go', java: 'java', rb: 'ruby', php: 'php', sh: 'shell', html: 'html', css: 'css', json: 'json', md: 'markdown', yml: 'yaml', yaml: 'yaml', toml: 'ini', sql: 'sql' }));
export const langOf = (path) => LANG.get(String(path).split('.').pop().toLowerCase()) ?? 'plaintext';

// '' when valid, otherwise the message to show under the field.
export function commitMessageError(msg) {
  const s = String(msg ?? '').trim();
  if (!s) return 'Write a commit message.';
  if (s.length > 2000) return 'Keep the commit message under 2000 characters.';
  return '';
}

// Simplified git check-ref-format rules, enough to catch what GitHub refuses.
export function branchError(name) {
  const b = String(name ?? '').trim();
  if (!b) return 'Enter a branch name.';
  if (b.length > 255) return 'Branch names are at most 255 characters.';
  if (/[\s~^:?*[\\\x00-\x1f\x7f]/.test(b) || b.includes('..') || b.includes('@{') || b.includes('//')) return 'Branch names cannot contain spaces, "..", "//", "@{" or any of ~ ^ : ? * [ \\.';
  if (b.startsWith('/') || b.startsWith('-') || b.endsWith('/') || b.endsWith('.') || b.endsWith('.lock')) return 'This branch name is not valid.';
  return '';
}

// Same rule as NAME_RE in server/modules/projects/index.js.
const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export function projectNameError(name) {
  const s = String(name ?? '');
  if (!s) return 'Name the project.';
  if (s.length > 60 || !PROJECT_NAME.test(s)) return 'Use letters, digits, dot, dash and underscore. Start with a letter or digit, up to 60 characters.';
  return '';
}

// Turns a repo name into a valid project name ('.github' -> 'github', 'my app' -> 'my-app').
export function projectNameFor(repoName) {
  const s = String(repoName ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 60);
  return s || 'repo';
}

export const repoKey = (r) => `${r.owner}/${r.name}`;

// Case-insensitive match on owner/name. An empty query keeps everything.
export function filterRepos(repos, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return repos;
  return repos.filter((r) => repoKey(r).toLowerCase().includes(q));
}

// Appends one page of repos, dropping repeats (GitHub pages can shift while you page).
export function mergeRepos(existing, incoming) {
  const seen = new Set();
  const out = [];
  for (const r of [...existing, ...incoming]) {
    const k = repoKey(r);
    if (!seen.has(k)) { seen.add(k); out.push(r); }
  }
  return out;
}

export const shortSha = (sha) => (typeof sha === 'string' ? sha.slice(0, 7) : '');

// The server returns 400 "Your GitHub token was rejected. Reconnect…" when a saved token was revoked or expired.
export const isTokenRejected = (err) => err?.status === 400 && /token was rejected/i.test(String(err.message ?? ''));

// Only hand the browser to GitHub's own sign-in page: the { url } from GET /api/github/oauth/start.
export const isGitHubAuthUrl = (url) => typeof url === 'string' && url.startsWith('https://github.com/');

// OAuth callback errors arrive as #scm&github_error=<code> (see the server's GitHub module).
const GITHUB_ERRORS = {
  state: 'The GitHub sign-in expired or did not match. Start it again.',
  denied: 'GitHub sign-in was cancelled.',
  missing_code: 'GitHub did not send back a sign-in code. Try again.',
  provider_error: 'GitHub returned an error during sign-in. Try again, or use a token.',
};
export const githubErrorMessage = (code) => GITHUB_ERRORS[code] ?? 'GitHub sign-in failed. Try again, or use a token.';
// The code from a hash like '#scm&github_error=denied', or null.
export function githubErrorFromHash(hash) {
  const m = /[#&?]github_error=([a-z_]+)/.exec(String(hash ?? ''));
  return m ? m[1] : null;
}

// A count from a server field that may be a number or a list of paths.
export const countOf = (v) => (Array.isArray(v) ? v.length : Number.isFinite(v) ? Math.max(0, v) : 0);

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Keeps the user's unticked files unticked across refreshes; files new since last time are ticked.
export function reconcileSelection(prevSelected, prevKnown, paths) {
  return {
    known: new Set(paths),
    selected: new Set(paths.filter((p) => !prevKnown.has(p) || prevSelected.has(p))),
  };
}
