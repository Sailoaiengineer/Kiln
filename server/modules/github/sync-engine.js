// GitHub sync for one project at a time: import, status, commit (fast-forward only) and pull (three-way merge).
// Git calls go through the caller's client (client.js); file access goes through ctx.services.sync.
// github_base holds the git blob sha of every tracked file at github_links.base_sha, so changes are computed
// by comparing the project's files with that base.
import { tx } from '../../lib/db.js';
import { HttpError, str } from '../../lib/http.js';
import { requireRole } from '../../lib/access.js';
import { gitBlobSha } from './client.js';
import { merge3, changes } from './merge.js';

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILES = 2000;
const MAX_IMPORT_TEXT = 40 * 1024 * 1024; // project text after an import, in the sync doc's units (cap is 50 MiB; the rest is headroom for edits)
const CONCURRENCY = 8;
// fatal: invalid UTF-8 throws. ignoreBOM: a BOM stays in the text, so the bytes round-trip and the sha matches.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const NOT_ON_BRANCH = 'GitHub has new commits on this branch. Pull first.';

// Why a repo path can never be a project file, or null. Same name rules as the sync module's writeFile.
function skipByPath(path) {
  if (path.split('/')[0] === '.git') return '.git directory';
  if (path.length > 256 || /[\\\0]/.test(path) || path.split('/').some((s) => s === '' || s === '.' || s === '..')) {
    return 'File name not supported';
  }
  return null;
}

// { text } for text files, { reason } otherwise.
function decode(buf) {
  if (buf.length > MAX_FILE_BYTES) return { reason: 'Larger than 1 MB' };
  if (buf.includes(0)) return { reason: 'Binary file' };
  try { return { text: utf8.decode(buf) }; } catch { return { reason: 'Not UTF-8 text' }; }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export function createEngine({ db, sync, clientFor }) {
  // Blobs never change, so one that is not text stays that way: sha -> reason. Otherwise every pull downloads every binary again.
  const notText = new Map();
  const readBlob = async (gh, owner, repo, sha) => {
    if (notText.has(sha)) return { reason: notText.get(sha) };
    const d = decode(await gh.getBlob(owner, repo, sha));
    if (d.text === undefined) {
      if (notText.size >= 200_000) notText.delete(notText.keys().next().value);
      notText.set(sha, d.reason);
    }
    return d;
  };
  const queues = new Map(); // projectId -> settled tail of the last queued operation

  // One operation per project at a time; a failed operation does not block the ones after it.
  const exclusive = (projectId, fn) => {
    const run = (queues.get(projectId) ?? Promise.resolve()).then(() => fn());
    const tail = run.then(() => {}, () => {});
    queues.set(projectId, tail);
    tail.then(() => { if (queues.get(projectId) === tail) queues.delete(projectId); });
    return run;
  };

  const linkOf = (projectId) => db.prepare('SELECT * FROM github_links WHERE project_id = ?').get(projectId);
  const requireLink = (projectId) => {
    const link = linkOf(projectId);
    if (!link) throw new HttpError(400, 'Project is not linked to GitHub');
    return link;
  };
  const baseOf = (projectId) => new Map(db.prepare('SELECT path, sha FROM github_base WHERE project_id = ?').all(projectId).map((r) => [r.path, r.sha]));
  const linkView = (l) => ({ owner: l.owner, repo: l.repo, branch: l.branch, baseSha: l.base_sha });

  return {
    // Links the project to a branch and imports its text files. Repo files overwrite same-path project files.
    async importRepo(projectId, target, userId) {
      requireRole(db, projectId, userId, 'Admin');
      const owner = str(target?.owner, 'owner', { max: 100 });
      const repo = str(target?.repo, 'repo', { max: 100 });
      const branch = str(target?.branch, 'branch', { max: 255 });
      return exclusive(projectId, async () => {
        const gh = clientFor(userId);
        const head = await gh.getBranchHead(owner, repo, branch);
        const { tree } = await gh.getCommit(owner, repo, head);
        const blobs = (await gh.getTree(owner, repo, tree)).sort(byPath);

        const skipped = [];
        const candidates = [];
        for (const b of blobs) {
          const reason = skipByPath(b.path) ?? (b.size > MAX_FILE_BYTES ? 'Larger than 1 MB' : null);
          if (reason) skipped.push({ path: b.path, reason }); else candidates.push(b);
        }
        // Binary and non-UTF-8 files do not use up the 2000-file budget: each round reads only as many blobs as are left in it.
        const imported = [];
        let next = 0;
        while (next < candidates.length && imported.length < MAX_FILES) {
          const batch = candidates.slice(next, next + MAX_FILES - imported.length);
          next += batch.length;
          const decoded = await mapLimit(batch, CONCURRENCY, async (b) => ({ b, ...await readBlob(gh, owner, repo, b.sha) }));
          for (const { b, text, reason } of decoded) {
            if (reason) skipped.push({ path: b.path, reason });
            else imported.push({ path: b.path, sha: b.sha, text });
          }
        }
        // The rest are not fetched at all.
        for (const b of candidates.slice(next)) skipped.push({ path: b.path, reason: 'Over the 2000-file limit' });

        // Over the doc cap, every edit would be refused, so the whole import is refused instead.
        const incoming = new Set(imported.map((f) => f.path));
        const local = await sync.getProjectFiles(projectId);
        if (new Set([...local.keys(), ...incoming]).size > MAX_FILES) throw new HttpError(413, 'Import would exceed 2000 project files.');
        let textSize = imported.reduce((n, f) => n + Buffer.byteLength(f.text), 0);
        for (const [p, t] of local) if (!incoming.has(p)) textSize += Buffer.byteLength(t);
        if (textSize > MAX_IMPORT_TEXT) throw new HttpError(413, 'This repository has more than 40 MB of text, which is too large for a Kiln project. Nothing was imported.');

        // Files are written before the link is stored, so a link never points at files that are missing.
        for (const f of imported) await sync.writeFile(projectId, f.path, f.text);
        tx(db, () => {
          db.prepare(`INSERT INTO github_links (project_id, owner, repo, branch, base_sha, linked_by, linked_at) VALUES (?,?,?,?,?,?,?)
            ON CONFLICT (project_id) DO UPDATE SET owner = excluded.owner, repo = excluded.repo, branch = excluded.branch,
              base_sha = excluded.base_sha, linked_by = excluded.linked_by, linked_at = excluded.linked_at`)
            .run(projectId, owner, repo, branch, head, userId, Date.now());
          db.prepare('DELETE FROM github_base WHERE project_id = ?').run(projectId);
          const ins = db.prepare('INSERT INTO github_base (project_id, path, sha) VALUES (?,?,?)');
          for (const f of imported) ins.run(projectId, f.path, f.sha);
        });
        return { imported: imported.length, skipped: skipped.sort(byPath) };
      });
    },

    status(projectId) {
      return exclusive(projectId, async () => {
        const link = linkOf(projectId);
        if (!link) return { link: null, changes: [] };
        const local = await sync.getProjectFiles(projectId);
        return { link: linkView(link), changes: changes(baseOf(projectId), local, gitBlobSha) };
      });
    },

    // Commits the changed files (or only `paths`) on top of base_sha. Refused when the branch moved on GitHub.
    async commit(projectId, { message, paths } = {}, userId) {
      requireRole(db, projectId, userId, 'Editor');
      const msg = str(message, 'message', { max: 2000 });
      if (paths !== undefined && (!Array.isArray(paths) || !paths.every((p) => typeof p === 'string'))) {
        throw new HttpError(400, 'paths must be a list of file paths');
      }
      return exclusive(projectId, async () => {
        const link = requireLink(projectId);
        const local = await sync.getProjectFiles(projectId);
        const only = paths && new Set(paths);
        const picked = changes(baseOf(projectId), local, gitBlobSha).filter((c) => !only || only.has(c.path));
        if (!picked.length) throw new HttpError(400, 'Nothing to commit');
        // Pull cannot merge a file over 1 MB (import skips them too), so a commit of one would break every later pull.
        const big = picked.find((c) => c.status !== 'deleted' && Buffer.byteLength(local.get(c.path)) > MAX_FILE_BYTES);
        if (big) throw new HttpError(413, `${big.path} is larger than 1 MB. Kiln does not commit files that size, so nothing was committed.`);

        const { owner, repo, branch } = link;
        const gh = clientFor(userId);
        if ((await gh.getBranchHead(owner, repo, branch)) !== link.base_sha) throw new HttpError(409, NOT_ON_BRANCH);
        const { tree } = await gh.getCommit(owner, repo, link.base_sha);
        // Remote modes are kept so an executable or symlink stays one. A new file must not overwrite a remote file Kiln does not track (binary, oversized, or past the file limit).
        const remote = new Map((await gh.getTree(owner, repo, tree)).map((b) => [b.path, b]));
        const clash = picked.find((c) => c.status === 'added' && remote.has(c.path));
        if (clash) throw new HttpError(409, `${clash.path} already exists on GitHub and is not tracked here, so it was not overwritten`);
        const blobShas = await mapLimit(picked, CONCURRENCY, (c) => (c.status === 'deleted' ? null : gh.createBlob(owner, repo, local.get(c.path))));
        const newTree = await gh.createTree(owner, repo, tree, picked.map((c, i) => ({ path: c.path, mode: remote.get(c.path)?.mode, sha: blobShas[i] })));
        const sha = await gh.createCommit(owner, repo, { message: msg, tree: newTree, parents: [link.base_sha] });
        await gh.updateRef(owner, repo, branch, sha);

        // Only committed paths move their base. Anything not picked keeps its old base and stays a change.
        tx(db, () => {
          db.prepare('UPDATE github_links SET base_sha = ? WHERE project_id = ?').run(sha, projectId);
          const del = db.prepare('DELETE FROM github_base WHERE project_id = ? AND path = ?');
          const upsert = db.prepare(`INSERT INTO github_base (project_id, path, sha) VALUES (?,?,?)
            ON CONFLICT (project_id, path) DO UPDATE SET sha = excluded.sha`);
          picked.forEach((c, i) => {
            if (c.status === 'deleted') del.run(projectId, c.path);
            else upsert.run(projectId, c.path, blobShas[i]);
          });
        });
        return { sha, committed: picked.map((c) => c.path) };
      });
    },

    // Brings the remote branch into the project with a per-file three-way merge against the base.
    async pull(projectId, userId) {
      requireRole(db, projectId, userId, 'Editor');
      return exclusive(projectId, async () => {
        const link = requireLink(projectId);
        const { owner, repo, branch } = link;
        const gh = clientFor(userId);
        const head = await gh.getBranchHead(owner, repo, branch);
        if (head === link.base_sha) return { updated: [], deleted: [], conflicts: [] };

        const { tree } = await gh.getCommit(owner, repo, head);
        const remote = new Map((await gh.getTree(owner, repo, tree)).map((b) => [b.path, b]));
        const base = baseOf(projectId);
        const local = await sync.getProjectFiles(projectId);
        const paths = [...new Set([...base.keys(), ...remote.keys(), ...local.keys()])].sort();
        const ourMoved = (p) => (local.has(p) ? gitBlobSha(local.get(p)) !== base.get(p) : base.has(p));

        // Fetch first, write after: a network failure leaves the project untouched.
        // Files left out of the import because the project is full stay out, so they are not fetched either.
        let room = MAX_FILES - local.size;
        const isNew = (p) => !base.has(p) && !local.has(p);
        const moved = paths.filter((p) => remote.get(p)?.sha !== base.get(p));
        const remoteText = new Map(); // path -> text, or null when the remote version is not a project file
        await mapLimit(moved.filter((p) => remote.has(p) && !(room <= 0 && isNew(p))), CONCURRENCY, async (p) => {
          const b = remote.get(p);
          const skip = skipByPath(p) ?? (b.size > MAX_FILE_BYTES ? 'Larger than 1 MB' : null);
          remoteText.set(p, skip ? null : ((await readBlob(gh, owner, repo, b.sha)).text ?? null));
        });
        const needBase = moved.filter((p) => base.has(p) && remoteText.get(p) != null && local.has(p) && ourMoved(p));
        const baseText = new Map();
        await mapLimit(needBase, CONCURRENCY, async (p) => {
          const d = decode(await gh.getBlob(owner, repo, base.get(p)));
          if (d.reason === 'Larger than 1 MB') return; // legacy base: preserve local text as a conflict
          if (d.text === undefined) throw new HttpError(502, `The base version of ${p} is not text`);
          baseText.set(p, d.text);
        });

        const writes = new Map(); // path -> text
        const removes = [];
        const next = new Map(); // path -> sha of the tracked files at the new head
        const updated = [];
        const conflicts = [];
        for (const p of paths) {
          const baseSha = base.get(p);
          const remoteSha = remote.get(p)?.sha;
          const ours = local.get(p);
          if (remoteSha === baseSha) {
            if (remoteSha !== undefined) next.set(p, remoteSha);
            continue;
          }
          const t = remote.has(p) ? remoteText.get(p) ?? null : undefined; // undefined: deleted on the remote

          if (!ourMoved(p)) {
            if (t == null) { if (ours !== undefined) removes.push(p); continue; }
            if (isNew(p) && room-- <= 0) continue;
            next.set(p, remoteSha);
            if (t !== ours) { writes.set(p, t); updated.push(p); }
            continue;
          }

          // Changed on both sides.
          if (t === undefined) { if (ours !== undefined) conflicts.push(p); continue; } // deleted there, edited here: keep ours
          if (t === null) { if (ours !== undefined) conflicts.push(p); continue; } // no longer a project file: keep ours
          if (ours === undefined) { // edited there, deleted here: bring the remote version back and list it
            next.set(p, remoteSha);
            writes.set(p, t);
            conflicts.push(p);
            continue;
          }
          if (baseSha !== undefined && !baseText.has(p)) { conflicts.push(p); next.set(p, remoteSha); continue; }
          const m = merge3(baseSha === undefined ? '' : baseText.get(p), ours, t);
          next.set(p, remoteSha);
          if (m.text !== ours) writes.set(p, m.text);
          if (m.conflicts) conflicts.push(p);
          else if (m.text !== ours) updated.push(p);
        }

        // Text typed while the remote files were fetched would be overwritten by the merged text, so nothing is written.
        const now = await sync.getProjectFiles(projectId);
        if ([...writes.keys(), ...removes].some((p) => now.get(p) !== local.get(p))) {
          throw new HttpError(409, 'Files changed while the pull was running, so nothing was pulled. Pull again.');
        }
        const projected = new Map(now);
        for (const p of removes) projected.delete(p);
        for (const [p, text] of writes) projected.set(p, text);
        if (projected.size > MAX_FILES || [...projected.values()].reduce((n, s) => n + Buffer.byteLength(s), 0) > MAX_IMPORT_TEXT)
          throw new HttpError(413, 'Pull would exceed the project limits. Nothing was pulled.');
        for (const [p, text] of writes) await sync.writeFile(projectId, p, text);
        for (const p of removes) await sync.deleteFile(projectId, p);
        tx(db, () => {
          db.prepare('UPDATE github_links SET base_sha = ? WHERE project_id = ?').run(head, projectId);
          db.prepare('DELETE FROM github_base WHERE project_id = ?').run(projectId);
          const ins = db.prepare('INSERT INTO github_base (project_id, path, sha) VALUES (?,?,?)');
          for (const [p, sha] of next) ins.run(projectId, p, sha);
        });
        return { updated, deleted: removes, conflicts };
      });
    },

    // Forgets the link and its base. Project files stay as they are.
    unlink(projectId) {
      return exclusive(projectId, () => {
        tx(db, () => {
          db.prepare('DELETE FROM github_base WHERE project_id = ?').run(projectId);
          db.prepare('DELETE FROM github_links WHERE project_id = ?').run(projectId);
        });
        return { ok: true };
      });
    },
  };
}
