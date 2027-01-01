// Review of changes in a linked folder: for each changed file, the text it had "before" and the text Kiln has now, so the
// page shows a side-by-side diff with Accept and Reject. Accept moves "before" forward to the new text; Reject is an edit
// the page makes in the document (the folder link then writes it to disk), so the person's own typing is never replaced here.
//
// What "before" means is the review's mode:
//   outside    (the default) what a file held just before another program, such as Claude Code in a terminal, changed it.
//              The folder link records it (noteOutside) the moment it loads such a change.
//   checkpoint what every file held when the person (or `checkpoint` in Kiln's terminal) set a checkpoint. In a Git repo the
//              tracked files are kept as a Git object (`git stash create`, which changes nothing in the repo) and files Git does
//              not track are kept as copies in Kiln's database; outside Git every file is kept as a copy.
//   head       the last commit (HEAD) of a Git repo.
// Rows in folder_review_base hold per-file "before" texts: the outside records, the checkpoint copies, and every Accept.
import { execFile } from 'node:child_process';
import { SAFE_GIT_CONFIG, gitBin } from './git-bin.js';
import { HttpError } from '../../lib/http.js';
import { tx } from '../../lib/db.js';
import { legal } from '../../lib/project-files.js';
import { MAX_FILE, canon, ignoredPath, isUntitled, readRaw, textOf } from './files.js';

export const REVIEW_MIGRATION = {
  id: 'folder-003',
  sql: `CREATE TABLE folder_review (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      mode TEXT NOT NULL,           -- checkpoint | head (no row: outside)
      ref TEXT,                     -- the Git commit of a checkpoint, or HEAD; null for a checkpoint kept as copies
      at INTEGER NOT NULL
    );
    CREATE TABLE folder_review_base (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      base TEXT,                    -- null: the file did not exist before
      PRIMARY KEY (project_id, path)
    );`,
};

const MODES = ['outside', 'checkpoint', 'head'];
const GIT_MS = 15000;

// Runs git in root. Resolves to stdout (a string), or null when git fails or is not installed.
const git = (root, args) => new Promise((resolve) => {
  execFile(gitBin(), [...SAFE_GIT_CONFIG, '-c', 'core.quotepath=off', ...args], { cwd: root, timeout: GIT_MS, maxBuffer: 4 * MAX_FILE, encoding: 'utf8' },
    (err, out) => resolve(err ? null : out));
});
const zList = (out) => (out ?? '').split('\0').filter(Boolean);

// root(projectId) -> the linked folder; files(projectId) -> Promise<Map path -> Kiln's text>.
export function createReview({ db, root, files }) {
  const modeRow = (projectId) => db.prepare('SELECT mode, ref, at FROM folder_review WHERE project_id = ?').get(projectId) ?? { mode: 'outside', ref: null, at: null };
  const rows = (projectId) => new Map(db.prepare('SELECT path, base FROM folder_review_base WHERE project_id = ?').all(projectId).map((r) => [r.path, r.base]));
  const putBase = db.prepare('INSERT OR REPLACE INTO folder_review_base (project_id, path, base) VALUES (?,?,?)');
  const dropBase = db.prepare('DELETE FROM folder_review_base WHERE project_id = ? AND path = ?');
  const clear = (projectId) => {
    db.prepare('DELETE FROM folder_review_base WHERE project_id = ?').run(projectId);
    db.prepare('DELETE FROM folder_review WHERE project_id = ?').run(projectId);
  };
  const isRepo = async (dir) => (await git(dir, ['rev-parse', '--is-inside-work-tree']))?.trim() === 'true';

  // The text of path in a Git commit, or null when it is not there or is not text.
  async function gitText(dir, ref, path) {
    const out = await new Promise((resolve) => {
      execFile(gitBin(), [...SAFE_GIT_CONFIG, 'show', `${ref}:${path}`], { cwd: dir, timeout: GIT_MS, maxBuffer: 2 * MAX_FILE, encoding: 'buffer' }, (err, buf) => resolve(err ? null : buf));
    });
    return out && out.length <= MAX_FILE ? textOf(out) : null;
  }

  // "Before" for one path: its row, else the mode's source. undefined means "no record": the file has not changed.
  async function baseOf(projectId, path, mode = modeRow(projectId), own = rows(projectId)) {
    if (own.has(path)) return own.get(path);
    if (mode.mode === 'outside') return undefined;
    if (!mode.ref) return null; // checkpoint kept as copies: a file with no copy did not exist then
    return gitText(root(projectId), mode.ref, path);
  }

  // A file Kiln does not hold but the disk does (over 1 MB, binary, a link) is not shown as deleted.
  const onDisk = async (projectId, path) => !!(await readRaw(root(projectId), path).catch(() => ({ skip: 'unreadable' })));

  async function changes(projectId) {
    const mode = modeRow(projectId);
    const own = rows(projectId);
    const now = await files(projectId);
    const dir = root(projectId);
    const candidates = new Set(own.keys());
    if (mode.mode !== 'outside') {
      if (!mode.ref) for (const p of now.keys()) candidates.add(p);
      else {
        for (const p of zList(await git(dir, ['diff', '--name-only', '-z', '--no-renames', mode.ref, '--']))) candidates.add(p);
        const inRef = new Set(zList(await git(dir, ['ls-tree', '-r', '--name-only', '-z', mode.ref])));
        for (const p of now.keys()) if (!inRef.has(p)) candidates.add(p);
      }
    }
    const out = [];
    for (const path of [...candidates].sort()) {
      if (!legal(path) || ignoredPath(path) || isUntitled(path)) continue;
      const base = await baseOf(projectId, path, mode, own);
      if (base === undefined) continue;
      const cur = now.get(path);
      if (cur === undefined && base === null) { if (own.has(path) && mode.mode === 'outside') dropBase.run(projectId, path); continue; }
      if (cur !== undefined && base !== null && canon(base) === cur) { if (mode.mode === 'outside') dropBase.run(projectId, path); continue; }
      if (cur === undefined && (await onDisk(projectId, path))) continue;
      out.push({ path, status: base === null ? 'added' : cur === undefined ? 'deleted' : 'changed' });
    }
    return out;
  }

  return {
    // The folder link loaded a change that Kiln's user did not type: keep what the file held before, once per file.
    // before: the old text, or null for a new file. Returns true when this is a new entry in the review.
    noteOutside(projectId, path, before) {
      if (modeRow(projectId).mode !== 'outside' || isUntitled(path) || ignoredPath(path)) return false;
      if (db.prepare('SELECT 1 FROM folder_review_base WHERE project_id = ? AND path = ?').get(projectId, path)) return false;
      putBase.run(projectId, path, before);
      return true;
    },

    async list(projectId) {
      const mode = modeRow(projectId);
      return { mode: mode.mode, at: mode.at, git: await isRepo(root(projectId)), files: await changes(projectId) };
    },

    async file(projectId, path) {
      if (typeof path !== 'string' || !legal(path)) throw new HttpError(400, 'Not a valid file name.');
      const base = await baseOf(projectId, path);
      const current = (await files(projectId)).get(path) ?? null;
      return { path, base: base === undefined ? current : base, current };
    },

    // Accept: "before" becomes the text the page sends (all of the new text, or "before" with one block taken in).
    accept(projectId, path, base) {
      if (typeof path !== 'string' || !legal(path)) throw new HttpError(400, 'Not a valid file name.');
      if (base !== null && (typeof base !== 'string' || Buffer.byteLength(base) > MAX_FILE)) throw new HttpError(400, 'Send the text to keep as the file before, up to 1 MB.');
      putBase.run(projectId, path, base === null ? null : canon(base));
    },

    // Starts a mode. A checkpoint is taken now; outside starts empty. Returns what list() returns.
    async setMode(projectId, mode) {
      if (!MODES.includes(mode)) throw new HttpError(400, 'Choose outside, checkpoint or head.');
      const dir = root(projectId);
      const repo = await isRepo(dir);
      if (mode === 'head' && (!repo || (await git(dir, ['rev-parse', '--verify', '-q', 'HEAD'])) === null)) {
        throw new HttpError(400, 'This folder has no Git commit to compare with. Use a checkpoint instead.');
      }
      let ref = mode === 'head' ? 'HEAD' : null;
      const copies = new Map();
      if (mode === 'checkpoint') {
        const now = await files(projectId);
        // stash create writes a commit object of the tracked files and changes no branch, index or file. Empty: nothing changed.
        const head = repo ? (await git(dir, ['rev-parse', '--verify', '-q', 'HEAD']))?.trim() : null;
        const stash = head ? (await git(dir, ['stash', 'create']))?.trim() : null;
        ref = stash || head || null;
        const inRef = ref ? new Set(zList(await git(dir, ['ls-tree', '-r', '--name-only', '-z', ref]))) : new Set();
        for (const [path, text] of now) if (!inRef.has(path) && !isUntitled(path)) copies.set(path, text);
      }
      tx(db, () => {
        clear(projectId);
        if (mode !== 'outside') db.prepare('INSERT INTO folder_review (project_id, mode, ref, at) VALUES (?,?,?,?)').run(projectId, mode, ref, Date.now());
        for (const [path, text] of copies) putBase.run(projectId, path, text);
      });
      return this.list(projectId);
    },
  };
}
