// Git for a linked folder: the last commits, the branches, switching branch, and undoing a commit. Shown as the Git
// section in Source Control (src/git). Undo is either a new commit that reverses one (git revert, safe at any time),
// or, for the last commit when it was never pushed, taking that commit away while its changes stay in the files
// (git reset --soft). Nothing here pushes, pulls, deletes a branch or throws away changes in the files.
import { execFile } from 'node:child_process';
import { HttpError } from '../../lib/http.js';
import { SAFE_GIT_CONFIG, gitBin } from './git-bin.js';

const GIT_MS = 15000;
const LOG_MAX = 50;
const SEP = '\x1f';
const SHA = /^[0-9a-f]{7,40}$/;

// Runs git in dir. Resolves to { ok, out, err }; never rejects (a missing git gives ok false).
const run = (dir, args) => new Promise((resolve) => {
  execFile(gitBin(), [...SAFE_GIT_CONFIG, '-c', 'core.quotepath=off', ...args], { cwd: dir, timeout: GIT_MS, maxBuffer: 4 << 20, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' } },
    (err, out, stderr) => resolve({ ok: !err, out: out ?? '', err: String(stderr || err?.message || '').trim() }));
});
const lines = (s) => s.split('\n').filter(Boolean);
// The last line git wrote, without its "error: " or "fatal: " word, for a message the person can read.
const why = (r) => (lines(r.err).filter((l) => !l.startsWith('hint:')).pop() ?? '').replace(/^(error|fatal): /, '');

// root(projectId) -> the linked folder.
export function createGit({ root }) {
  async function repo(projectId) {
    const dir = root(projectId);
    const r = await run(dir, ['rev-parse', '--is-inside-work-tree']);
    if (r.out.trim() !== 'true') throw new HttpError(400, 'This folder is not a Git repository.');
    return dir;
  }
  // Commits on this branch that no remote branch has (all of them when there is no remote).
  const unpushed = async (dir) => new Set(lines((await run(dir, ['rev-list', '-n', '1000', 'HEAD', '--not', '--remotes'])).out));

  async function info(projectId) {
    const dir = root(projectId);
    if ((await run(dir, ['rev-parse', '--is-inside-work-tree'])).out.trim() !== 'true') return { git: false };
    const branch = (await run(dir, ['symbolic-ref', '--short', '-q', 'HEAD'])).out.trim() || null;
    const hasHead = (await run(dir, ['rev-parse', '--verify', '-q', 'HEAD'])).ok;
    const local = hasHead ? await unpushed(dir) : new Set();
    const log = hasHead ? lines((await run(dir, ['log', '-n', String(LOG_MAX), `--format=%H${SEP}%h${SEP}%s${SEP}%an${SEP}%at${SEP}%P`, 'HEAD', '--'])).out) : [];
    const commits = log.map((l) => {
      const [sha, short, subject, author, at, parents] = l.split(SEP);
      return { sha, short, subject, author, date: Number(at) * 1000, pushed: !local.has(sha), merge: parents.trim().includes(' '), first: !parents.trim() };
    });
    const branches = lines((await run(dir, ['for-each-ref', `--format=%(refname:short)${SEP}%(HEAD)`, 'refs/heads'])).out)
      .map((l) => { const [name, head] = l.split(SEP); return { name, current: head === '*' }; });
    const clean = (await run(dir, ['status', '--porcelain', '--untracked-files=no'])).out.trim() === '';
    return { git: true, branch, branches, commits, clean, more: commits.length === LOG_MAX };
  }

  // A new commit that reverses `sha`. On a clash git's half-done revert is taken back, so nothing changes.
  async function revert(projectId, sha) {
    if (typeof sha !== 'string' || !SHA.test(sha)) throw new HttpError(400, 'Choose a commit.');
    const dir = await repo(projectId);
    if (!(await run(dir, ['merge-base', '--is-ancestor', sha, 'HEAD'])).ok) throw new HttpError(400, 'That commit is not on this branch.');
    const parents = (await run(dir, ['rev-list', '--parents', '-n', '1', sha])).out.trim().split(' ').length - 1;
    if (parents > 1) throw new HttpError(400, 'This is a merge commit. Undo it in a terminal with git revert -m 1, so you choose which side stays.');
    if (parents === 0) throw new HttpError(400, 'This is the first commit, so there is nothing before it to go back to.');
    const r = await run(dir, ['revert', '--no-edit', sha]);
    if (!r.ok) {
      await run(dir, ['revert', '--abort']);
      throw new HttpError(409, `This commit could not be undone, so nothing changed. Git said: ${why(r) || 'it clashes with later changes.'}`);
    }
    return info(projectId);
  }

  // Takes the last commit away; its changes stay in the files, ready to commit again. Only when it was never pushed.
  async function undoLast(projectId, sha, confirmed) {
    if (confirmed !== true) throw new HttpError(400, 'Undoing the last commit needs a yes first.');
    const dir = await repo(projectId);
    const head = (await run(dir, ['rev-parse', 'HEAD'])).out.trim();
    if (!sha || sha !== head) throw new HttpError(409, 'That is no longer the last commit. Look at the history again.');
    if (!(await run(dir, ['rev-parse', '--verify', '-q', 'HEAD~1'])).ok) throw new HttpError(400, 'This is the first commit, so there is nothing before it to go back to.');
    if (!(await unpushed(dir)).has(head)) throw new HttpError(400, 'This commit was pushed, so others may have it. Use Revert, which adds a new commit instead.');
    const r = await run(dir, ['reset', '--soft', 'HEAD~1']);
    if (!r.ok) throw new HttpError(409, `The commit could not be undone. Git said: ${why(r)}`);
    return info(projectId);
  }

  async function switchBranch(projectId, name) {
    const dir = await repo(projectId);
    const known = lines((await run(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).out);
    if (typeof name !== 'string' || !known.includes(name)) throw new HttpError(400, 'Choose a branch from the list.');
    const r = await run(dir, ['switch', '--no-guess', name]);
    if (!r.ok) throw new HttpError(409, `Git did not switch branch: ${why(r)}`);
    return info(projectId);
  }

  return { info, revert, undoLast, switchBranch };
}
