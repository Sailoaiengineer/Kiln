// Module: github. Links a project to a GitHub repo. Import, commit, pull and diff base reads run with the CALLER's
// GitHub token, so GitHub enforces their access and records them as the author. Tokens are encrypted at rest.
import { randomBytes } from 'node:crypto';
import { HttpError, str } from '../../lib/http.js';
import { requireRole, roleIn } from '../../lib/access.js';
import { createLimiter } from '../../lib/ratelimit.js';
import { keyBox } from '../ai/crypto.js';
import { createGitHub } from './client.js';
import { createEngine } from './sync-engine.js';
import { migrations } from './schema.js';

const TOKEN_RE = /^(ghp_|github_pat_|gho_)[A-Za-z0-9_]+$/;
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,255}$/;
const STATE_MS = 10 * 60e3;
const COOKIE = 'kiln_github_oauth';
const TIMEOUT_MS = 10e3;
const SYNC_WINDOW_MS = 60_000;
const SYNC_MAX = 10; // link, commit and pull per user per minute
const BROWSE_MAX = 30; // repo listing and OAuth starts per user per minute

const closers = new WeakMap(); // ctx -> teardown, so several apps (tests) can run in one process

const validRef = (b) => typeof b === 'string' && BRANCH_RE.test(b) && !b.includes('..') && !b.includes('//') && !b.startsWith('/') && !b.endsWith('/');
// Same rules as sync's file paths: relative, no empty, '.' or '..' segments.
const validFilePath = (p) => typeof p === 'string' && p.length > 0 && p.length <= 256 && !/[\\\0]/.test(p)
  && !p.startsWith('/') && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');

// GitHub 401 means the saved token was revoked. Passed through, the frontend would sign the user out of Kiln.
async function viaGitHub(fn) {
  try { return await fn(); } catch (e) {
    if (e.status === 401) throw new HttpError(400, 'Your GitHub token was rejected. Reconnect your GitHub account.');
    throw e;
  }
}

const cookieValue = (req, name) => req.headers.cookie?.split('; ').find((c) => c.startsWith(name + '='))?.slice(name.length + 1);

export default {
  name: 'github',
  migrations,

  init(ctx) {
    const { db, router: r, config, hub } = ctx;
    const box = keyBox(config.secretKey); // throws at startup when the secret is missing or malformed
    const limiter = createLimiter({ windowMs: SYNC_WINDOW_MS, max: SYNC_MAX });
    const browse = createLimiter({ windowMs: SYNC_WINDOW_MS, max: BROWSE_MAX });
    const secure = config.publicUrl.startsWith('https:') ? '; Secure' : '';

    const clientFor = (userId) => {
      const row = db.prepare('SELECT enc_token FROM github_accounts WHERE user_id = ?').get(userId);
      if (!row) throw new HttpError(400, 'Connect your GitHub account first');
      return createGitHub({ token: box.open(row.enc_token), fetch: ctx.fetch ?? globalThis.fetch });
    };
    const engine = createEngine({ db, sync: ctx.services.sync, clientFor });
    ctx.services.github = { status: (projectId) => engine.status(projectId) };

    const limit = (userId) => {
      if (!limiter.take(userId)) throw new HttpError(429, 'Too many GitHub sync requests. Wait a minute and try again.');
    };
    const browseLimit = (userId) => {
      if (!browse.take(userId)) throw new HttpError(429, 'Too many GitHub requests. Wait a minute and try again.');
    };
    const accountOf = (userId) => db.prepare('SELECT 1 FROM github_accounts WHERE user_id = ?').get(userId);
    // Base reads need a GitHub token. A member without an account borrows the linking user's token, while that user is still a member.
    const readerFor = (userId, linkedBy, projectId) => {
      if (accountOf(userId)) return userId;
      if (linkedBy && roleIn(db, projectId, linkedBy) && accountOf(linkedBy)) return linkedBy;
      throw new HttpError(400, 'Connect your GitHub account first');
    };
    const publish = (projectId, event, by, sha = null) => hub.publish(`project:${projectId}`, { t: 'project.github', projectId, event, by, sha });
    const linkOf = (projectId) => db.prepare('SELECT project_id FROM github_links WHERE project_id = ?').get(projectId);

    // ---- account: one GitHub account per Kiln user, the token is stored encrypted and never returned
    const saveAccount = (userId, login, token, scopes) => {
      db.prepare(`INSERT INTO github_accounts (user_id, login, enc_token, scopes, created_at) VALUES (?,?,?,?,?)
        ON CONFLICT (user_id) DO UPDATE SET login = excluded.login, enc_token = excluded.enc_token, scopes = excluded.scopes, created_at = excluded.created_at`)
        .run(userId, login, box.seal(token), scopes, Date.now());
    };

    r.get('/api/github/account', ({ user }) => {
      const row = db.prepare('SELECT login FROM github_accounts WHERE user_id = ?').get(user.id);
      return { connected: !!row, login: row?.login ?? null };
    });

    r.put('/api/github/account', async ({ body, user }) => {
      const token = str(body.token, 'token', { max: 255 }).trim();
      if (token.length < 20 || !TOKEN_RE.test(token)) {
        throw new HttpError(400, 'That does not look like a GitHub token. Use a fine-grained token (github_pat_…) or a classic token (ghp_…).');
      }
      const who = await viaGitHub(() => createGitHub({ token, fetch: ctx.fetch ?? globalThis.fetch }).me());
      saveAccount(user.id, who.login, token, who.scopes.join(','));
      return { connected: true, login: who.login };
    });

    r.delete('/api/github/account', ({ user }) => {
      db.prepare('DELETE FROM github_accounts WHERE user_id = ?').run(user.id);
      return { ok: true };
    });

    r.get('/api/github/repos', async ({ query, user }) => {
      browseLimit(user.id);
      const gh = clientFor(user.id);
      const page = query.page === undefined ? 1 : Number(query.page);
      return viaGitHub(() => gh.listRepos({ page }));
    });

    // ---- OAuth connect (only when GITHUB_CLIENT_ID is set). The state is single use, expires after 10 minutes,
    // is bound to the user who started the flow, and must match a cookie set on that same browser at /start.
    if (config.github.clientId && config.githubRepoOAuth !== false) { // the desktop app turns this off: its GitHub app has only the sign-in callback
      const states = new Map(); // state -> { userId, exp }; shortcut: in memory, so pending connects are lost on restart and not shared across instances
      const redirectUri = `${config.publicUrl}/api/github/oauth/callback`;

      r.get('/api/github/oauth/start', ({ res, user }) => {
        browseLimit(user.id);
        const now = Date.now();
        for (const [k, v] of states) if (v.exp <= now) states.delete(k);
        const state = randomBytes(24).toString('base64url');
        states.set(state, { userId: user.id, exp: now + STATE_MS });
        const q = new URLSearchParams({ client_id: config.github.clientId, redirect_uri: redirectUri, scope: 'repo', state });
        res.setHeader('set-cookie', `${COOKIE}=${state}; Max-Age=600; Path=/api/github/oauth; HttpOnly; SameSite=Lax${secure}`);
        return { url: `https://github.com/login/oauth/authorize?${q}` };
      });

      r.get('/api/github/oauth/callback', async ({ req, res, query }) => {
        const back = (fragment) => {
          res.writeHead(302, {
            location: `${config.publicUrl}/#${fragment}`,
            'cache-control': 'no-store',
            'set-cookie': `${COOKIE}=; Max-Age=0; Path=/api/github/oauth; HttpOnly; SameSite=Lax${secure}`,
          });
          res.end();
        };
        const fail = (code) => { ctx.log('warn', `github oauth failed: ${code}`); back(`scm&github_error=${code}`); };
        const entry = states.get(query.state);
        states.delete(query.state);
        if (!entry || entry.exp < Date.now() || cookieValue(req, COOKIE) !== query.state) return fail('state');
        if (query.error) return fail('denied');
        if (typeof query.code !== 'string' || !query.code) return fail('missing_code');
        try {
          const f = ctx.fetch ?? globalThis.fetch;
          const tr = await f('https://github.com/login/oauth/access_token', {
            method: 'POST',
            headers: { accept: 'application/json' },
            body: new URLSearchParams({ client_id: config.github.clientId, client_secret: config.github.clientSecret, code: query.code, redirect_uri: redirectUri }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
          const tok = tr.ok ? await tr.json().catch(() => null) : null;
          if (!tok?.access_token) return fail('provider_error');
          const who = await createGitHub({ token: tok.access_token, fetch: f }).me();
          saveAccount(entry.userId, who.login, tok.access_token, who.scopes.join(','));
          back('scm');
        } catch {
          fail('provider_error');
        }
      }, { public: true });
    }

    // ---- project link
    r.get('/api/projects/:id/github', ({ params, user }) => {
      requireRole(db, params.id, user.id, 'Viewer');
      return engine.status(params.id);
    });

    r.put('/api/projects/:id/github', async ({ params, body, user }) => {
      requireRole(db, params.id, user.id, 'Admin');
      const owner = str(body.owner, 'owner', { max: 39 });
      const repo = str(body.repo, 'repo', { max: 100 });
      const branch = str(body.branch, 'branch', { max: 255 });
      if (!OWNER_RE.test(owner)) throw new HttpError(400, 'owner is not a valid GitHub user or organization name');
      if (!REPO_RE.test(repo) || repo === '.' || repo === '..') throw new HttpError(400, 'repo is not a valid GitHub repository name');
      if (!validRef(branch)) throw new HttpError(400, 'branch is not a valid branch name');
      if (linkOf(params.id)) throw new HttpError(409, 'This project is already linked to a repository. Unlink it first.');
      limit(user.id);
      const summary = await viaGitHub(() => engine.importRepo(params.id, { owner, repo, branch }, user.id));
      publish(params.id, 'linked', user.id);
      return summary;
    });

    r.delete('/api/projects/:id/github', async ({ params, user }) => {
      requireRole(db, params.id, user.id, 'Admin');
      if (!linkOf(params.id)) throw new HttpError(404, 'This project is not linked to a repository');
      await engine.unlink(params.id);
      publish(params.id, 'unlinked', user.id);
      return { ok: true };
    });

    // ---- diff: the base text comes from GitHub with the caller's token; added files have no base
    r.get('/api/projects/:id/github/diff', async ({ params, query, user }) => {
      requireRole(db, params.id, user.id, 'Viewer');
      const path = str(query.path, 'path', { max: 256 });
      if (!validFilePath(path)) throw new HttpError(400, 'path is not a valid file path');
      const files = await ctx.services.sync.getProjectFiles(params.id);
      const current = files.get(path) ?? null;
      const base = db.prepare(`SELECT b.sha, l.owner, l.repo, l.linked_by FROM github_base b JOIN github_links l ON l.project_id = b.project_id
        WHERE b.project_id = ? AND b.path = ?`).get(params.id, path);
      if (current === null && !base) throw new HttpError(404, 'File not found');
      let baseText = null;
      if (base) {
        const gh = clientFor(readerFor(user.id, base.linked_by, params.id));
        baseText = (await viaGitHub(() => gh.getBlob(base.owner, base.repo, base.sha))).toString('utf8');
      }
      return { path, base: baseText, current };
    });

    // ---- commit and pull, as the caller
    r.post('/api/projects/:id/github/commit', async ({ params, body, user }) => {
      requireRole(db, params.id, user.id, 'Editor');
      const message = str(body.message, 'message', { max: 2000 });
      if (!message.trim()) throw new HttpError(400, 'message is required');
      let paths;
      if (body.paths !== undefined) {
        if (!Array.isArray(body.paths) || body.paths.length > 2000 || !body.paths.every(validFilePath)) {
          throw new HttpError(400, 'paths must be an array of up to 2000 file paths');
        }
        paths = body.paths;
      }
      limit(user.id);
      const out = await viaGitHub(() => engine.commit(params.id, { message, paths }, user.id));
      publish(params.id, 'committed', user.id, out.sha);
      return out;
    });

    r.post('/api/projects/:id/github/pull', async ({ params, user }) => {
      requireRole(db, params.id, user.id, 'Editor');
      limit(user.id);
      const out = await viaGitHub(() => engine.pull(params.id, user.id));
      publish(params.id, 'pulled', user.id);
      return out;
    });

    closers.set(ctx, () => { limiter.close(); browse.close(); });
  },

  close(ctx) { closers.get(ctx)?.(); closers.delete(ctx); },
};
