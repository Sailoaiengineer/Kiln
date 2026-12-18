// In-memory GitHub for tests. Same methods as createGitHub (client.js) over one repository. Git objects (blobs,
// trees, commits) live in a Map keyed by sha and are hashed the way git hashes them, so a blob sha equals
// gitBlobSha(text). Branch moves are fast-forward only, as on GitHub. Helpers simulate a teammate's push.
import { createHash } from 'node:crypto';
import { HttpError } from '../../lib/http.js';

const sha1 = (type, body) => createHash('sha1').update(`${type} ${body.length}\0`).update(body).digest('hex');
const toBuf = (v) => (Buffer.isBuffer(v) ? v : Buffer.from(v, 'utf8'));

export function createFakeGitHub({ login = 'octocat', owner = 'acme', repo = 'app', branch = 'main', files = {} } = {}) {
  const objects = new Map(); // sha -> { type: 'blob', data } | { type: 'tree', entries } | { type: 'commit', tree, parents, message }
  const branches = new Map(); // branch name -> commit sha
  let clock = 0; // commit timestamp stand-in: identical commits still get distinct shas

  const put = (type, body, value) => { const sha = sha1(type, body); objects.set(sha, value); return sha; };
  const putBlob = (buf) => put('blob', buf, { type: 'blob', data: buf });

  const obj = (sha, type, status = 404) => {
    const o = objects.get(sha);
    if (o?.type !== type) throw new HttpError(status, `${type} ${sha} not found`);
    return o;
  };
  const treeOf = (sha) => (objects.get(sha)?.type === 'commit' ? objects.get(sha).tree : sha);
  const headOf = (b) => {
    const sha = branches.get(b);
    if (!sha) throw new HttpError(404, `Branch ${b} not found`);
    return sha;
  };
  const check = (o, r) => { if (o !== owner || r !== repo) throw new HttpError(404, 'Repository not found'); };

  // Flat path -> blob sha map of a tree, walking subtrees.
  function flatten(treeSha, prefix = '', out = new Map()) {
    for (const e of obj(treeSha, 'tree').entries) {
      if (e.type === 'tree') flatten(e.sha, `${prefix}${e.name}/`, out);
      else out.set(prefix + e.name, e.sha);
    }
    return out;
  }

  // Writes the nested tree objects for a flat map and returns the root tree sha.
  function putTree(flat) {
    const entries = new Map(); // name -> { name, type, sha }
    const subdirs = new Map(); // dir -> flat map of the paths below it
    for (const [path, sha] of flat) {
      const i = path.indexOf('/');
      if (i < 0) entries.set(path, { name: path, type: 'blob', sha });
      else {
        const dir = path.slice(0, i);
        if (!subdirs.has(dir)) subdirs.set(dir, new Map());
        subdirs.get(dir).set(path.slice(i + 1), sha);
      }
    }
    for (const [dir, sub] of subdirs) {
      if (entries.has(dir)) throw new HttpError(422, `File and directory share the name ${dir}`);
      entries.set(dir, { name: dir, type: 'tree', sha: putTree(sub) });
    }
    const list = [...entries.values()].sort((a, b) => {
      const ka = a.type === 'tree' ? `${a.name}/` : a.name;
      const kb = b.type === 'tree' ? `${b.name}/` : b.name;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    const body = Buffer.concat(list.map((e) => Buffer.from(`${e.type === 'tree' ? '40000' : '100644'} ${e.name}\0${e.sha}\n`)));
    return put('tree', body, { type: 'tree', entries: list });
  }

  // entries: [{ path, sha }], sha null deletes the path. Returns a new flat map.
  function applyEntries(flat, entries) {
    const out = new Map(flat);
    for (const { path, sha } of entries) {
      if (sha === null) out.delete(path);
      else { obj(sha, 'blob', 422); out.set(path, sha); }
    }
    return out;
  }

  function putCommit({ tree, parents, message }) {
    const body = Buffer.from(`tree ${tree}\n${parents.map((p) => `parent ${p}\n`).join('')}author ${login} ${++clock}\n\n${message}\n`);
    return put('commit', body, { type: 'commit', tree, parents, message });
  }

  // True when walking back from `from` reaches `target`.
  function reaches(from, target) {
    const seen = new Set();
    const todo = [from];
    while (todo.length) {
      const s = todo.pop();
      if (s === target) return true;
      if (seen.has(s)) continue;
      seen.add(s);
      todo.push(...obj(s, 'commit').parents);
    }
    return false;
  }

  const entriesFrom = (changes) => Object.entries(changes).map(([path, v]) => ({ path, sha: v === null ? null : putBlob(toBuf(v)) }));

  // The initial commit, so the branch exists from the start.
  branches.set(branch, putCommit({
    tree: putTree(applyEntries(new Map(), entriesFrom(files))),
    parents: [],
    message: 'Initial commit',
  }));

  return {
    async me() { return { login, scopes: ['repo'] }; },

    async getRepo(o, r) {
      check(o, r);
      return { owner, name: repo, private: false, defaultBranch: branch };
    },

    async listBranches(o, r) {
      check(o, r);
      return [...branches].map(([name, sha]) => ({ name, sha }));
    },

    async getBranchHead(o, r, b) {
      check(o, r);
      return headOf(b);
    },

    async getCommit(o, r, sha) {
      check(o, r);
      const c = obj(sha, 'commit');
      return { sha, tree: c.tree, parents: [...c.parents] };
    },

    // Recursive listing of blobs under a tree sha (a commit sha is resolved to its tree).
    async getTree(o, r, sha) {
      check(o, r);
      const list = [...flatten(treeOf(sha))].map(([path, s]) => ({ path, sha: s, size: obj(s, 'blob').data.length, type: 'blob' }));
      return list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    },

    async getBlob(o, r, sha) {
      check(o, r);
      return Buffer.from(obj(sha, 'blob').data);
    },

    async createBlob(o, r, content) {
      check(o, r);
      if (typeof content !== 'string') throw new HttpError(400, 'file content must be a string');
      return putBlob(Buffer.from(content, 'utf8'));
    },

    async createTree(o, r, baseTree, entries) {
      check(o, r);
      return putTree(applyEntries(flatten(baseTree), entries));
    },

    async createCommit(o, r, { message, tree, parents }) {
      check(o, r);
      obj(tree, 'tree', 422);
      for (const p of parents) obj(p, 'commit', 422);
      return putCommit({ tree, parents, message });
    },

    // Fast-forward only: the new commit must descend from the branch head, otherwise 409.
    async updateRef(o, r, b, sha) {
      check(o, r);
      const cur = headOf(b);
      obj(sha, 'commit', 422);
      if (!reaches(sha, cur)) throw new HttpError(409, 'GitHub has new commits on this branch. Pull first.');
      branches.set(b, sha);
    },

    // Test helpers. A teammate pushes a commit on top of the branch head. files: { path: string | Buffer | null (delete) }.
    pushRemote(changes, message = 'Teammate commit') {
      const parent = headOf(branch);
      const flat = applyEntries(flatten(treeOf(parent)), entriesFrom(changes));
      const sha = putCommit({ tree: putTree(flat), parents: [parent], message });
      branches.set(branch, sha);
      return sha;
    },

    // Current head sha of the branch.
    head() { return headOf(branch); },

    // Text of every file at the branch head: Map path -> string.
    remoteFiles() {
      const out = new Map();
      for (const [path, s] of flatten(treeOf(headOf(branch)))) out.set(path, obj(s, 'blob').data.toString('utf8'));
      return out;
    },
  };
}
