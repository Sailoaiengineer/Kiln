# Kiln v3 plan and team contracts

Read `docs/V2-ARCHITECTURE.md` first: every v2 contract still holds. This file adds the v3 contracts. They are fixed: if you need one changed, say so in your report instead of changing it.

## Rules for every agent
- Edit ONLY the files your brief says you own. Read anything. If you need a change elsewhere, put it in your report.
- Do NOT edit `src/main.js`, `src/style.css`, `server/modules/index.js` or `package.json` files unless your brief says so. The manager integrates.
- No new npm dependencies unless your brief names them.
- Every non-trivial function gets a node:test test next to it (`*.test.js`). Run only your own tests while working:
  `cd server && node --no-warnings=ExperimentalWarning --test path/to/your.test.js` or `node --test src/path/your.test.js`.
- Validate input at every boundary, check roles before acting, never log tokens/keys, escape user content (`esc()`) before innerHTML.
- UI: dark IDE look, tokens from src/style.css only, amber accent, Lucide icons via `icon()`, keyboard reachable, aria-labels on icon buttons. Put CSS for your UI in your own `.css` file (imported from your JS module).
- No TODOs, stubs, fake data or "simulated" behaviour in delivered code. Unfinished = rejected.
- Do not commit. Finish with a short report: files changed, what works, test command + result, anything you could not do.

## Group 1: GitHub sync (`server/modules/github/`, `src/scm/`)
Users connect GitHub with a fine-grained **personal access token** (or OAuth when `GITHUB_CLIENT_ID` is set, scope `repo`). Tokens are encrypted with `keyBox(config.secretKey)` from `server/modules/ai/crypto.js`, never returned to clients.

Tables (migrations `github-001`... exported from `schema.js`):
- `github_accounts(user_id PK → users, login, enc_token, scopes, created_at)`
- `github_links(project_id PK → projects ON DELETE CASCADE, owner, repo, branch, base_sha, linked_by, linked_at)`
- `github_base(project_id, path, sha, PRIMARY KEY(project_id, path))` — git blob sha of each file at `base_sha`.

`client.js` exports `createGitHub({ token, fetch, apiBase = 'https://api.github.com' })` with async methods:
`me()`, `getRepo(owner, repo)`, `listRepos({ page })`, `listBranches(owner, repo)`, `getBranchHead(owner, repo, branch) → sha`,
`getTree(owner, repo, sha) → [{ path, sha, size, type }]` (recursive, blobs only), `getBlob(owner, repo, sha) → Buffer`,
`getCommit(owner, repo, sha) → { sha, tree, parents }`, `createBlob(owner, repo, content: string) → sha`, `createTree(owner, repo, baseTree, entries: [{ path, sha|null }]) → sha`,
`createCommit(owner, repo, { message, tree, parents }) → sha`, `updateRef(owner, repo, branch, sha)` (no force; GitHub 422 → `HttpError(409, ...)`).
Errors become `HttpError` with a clear message (401 → token invalid, 403 rate limit → message with reset time, 404 → not found). `gitBlobSha(text)` helper = sha1 of `blob <len>\0<content>`.

`merge.js` (pure): `merge3(base, ours, theirs) → { text, conflicts: number }` line-based diff3 with `<<<<<<< Kiln`, `=======`, `>>>>>>> GitHub` markers; `changes(baseShas: Map, files: Map<path,text>) → [{ path, status: 'added'|'modified'|'deleted' }]`; `lineDiff(a, b) → [{ op: ' '|'+'|'-', text }]`.

`sync-engine.js` exports `createEngine({ db, services, gh(userId) → client })`: `importRepo(projectId, { owner, repo, branch }, userId)`, `status(projectId)`, `commit(projectId, { message, paths? }, userId) → { sha }` (fast-forward only: remote moved → 409 "Pull first"), `pull(projectId, userId) → { updated: [paths], conflicts: [paths] }`.
Import rules: text files only (skip binaries: NUL byte or invalid UTF-8), skip files > 1 MB and `.git/`, max 2000 files; report skipped.

REST (index.js), all under a signed-in user:
- `GET/PUT/DELETE /api/github/account` — status `{ connected, login }` / save PAT `{ token }` (validated with `me()`) / disconnect.
- `GET /api/github/repos?page=` — repos of the connected account `[{ owner, name, private, defaultBranch }]`.
- `GET /api/projects/:id/github` — `{ link: { owner, repo, branch, baseSha } | null, changes: [...] }` (any member).
- `PUT /api/projects/:id/github` `{ owner, repo, branch }` — link + import (Admin+). Existing project files not in the repo stay and show as `added`.
- `DELETE /api/projects/:id/github` — unlink (Admin+).
- `GET /api/projects/:id/github/diff?path=` — `{ path, base, current }` text (any member).
- `POST /api/projects/:id/github/commit` `{ message, paths? }` (Editor+, uses the CALLER's GitHub token, author = their GitHub account).
- `POST /api/projects/:id/github/pull` (Editor+).
- Publishes `project.github { projectId, event: 'linked'|'committed'|'pulled'|'unlinked', by, sha }` on topic `project:<id>`.

Frontend `src/scm/`: `scm-page.js` exports `renderScmPage(host, { projectId, role, api: { get, post, put, del }, toast, openFile(path) }) → dispose()`. Shows connect-account card, repo picker + branch, changed files list (A/M/D badges), side-by-side diff (`monaco.editor.createDiffEditor`, theme `kiln`), commit box, Push and Pull buttons, conflict list. Pure helpers in `scm-model.js` with tests.

## Group 2: Desktop app (`desktop/`)
Electron 45 (`electron` + `electron-builder` devDependencies in `desktop/package.json`, its own package). Two modes:
- **Local**: the main process starts the Kiln server in-process via `createApp({ dbPath, dataDir, port: 0 → random, host: '127.0.0.1', distDir })` from `../server/app.js`, data in `app.getPath('userData')/kiln`, a persistent generated secret key, and loads it.
- **Team server**: loads a remote Kiln URL the user saved (https only, http allowed for localhost).
Files: `desktop/main.js` (lifecycle), `desktop/server-host.js` (start/stop embedded server, port, secret), `desktop/security.js` (pure policy: allowed navigation, external link handling, permission decisions, CSP), `desktop/preload.cjs` (contextBridge `window.kilnDesktop = { isDesktop, platform, version() → Promise, openServerPicker(), onDeepLink(fn) }`), `desktop/picker/` (server picker page), `desktop/menu.js`, `desktop/settings.js` (JSON settings: mode, servers, window bounds), `desktop/deeplink.js` (`kiln://invite/<token>` and `kiln://open/<projectId>` → app routes), packaging config in `desktop/package.json` `build` key, `desktop/test/`.
Security: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webviewTag: false`, deny all permission requests except `clipboard-sanitized-write`, `notifications` and `fullscreen` from the app origin, block navigation away from the app origin, open only http(s) links externally.

## Group 3: Scale to 50 and production hardening
- Target: 50 members per project, 50 concurrent sockets in one project editing one file, chatting and in the 3D scene. p95 server fan-out under 150 ms on this machine.
- `server/lib/ratelimit.js`: `createLimiter({ windowMs, max }) → { take(key) → boolean, reset(key) }` (sliding window, bounded memory, purge timer `unref`'d). Applied by the owners named in their briefs.
- Member cap: `config.maxMembers` (env `KILN_MAX_MEMBERS`, default 50); joining over the cap → 409.
- Load tests live in `server/test/load/` and are NOT in `npm test` (run with `npm run test:load`).
- Deploy files: `Dockerfile`, `docker-compose.yml`, `docs/DEPLOY.md` at repo root.

## Group 4: Shared AI and 3D
- Streaming: `POST /api/ai/chat` with `stream: true` responds `text/event-stream` with events `data: {"type":"delta","text":"..."}` ... then `data: {"type":"done","usage":{...},"costUsd":n,"remainingUsd":n|null}` or `data: {"type":"error","status":n,"message":"..."}`. Non-stream behaviour unchanged. Cap reservation logic unchanged.
- AI file edits: the assistant answers with edit blocks:
  ````
  ```edit path=src/main.py
  <<<<<<< SEARCH
  old lines
  =======
  new lines
  >>>>>>> REPLACE
  ```
  ````
  (empty SEARCH with a path that does not exist = create file). Proposals live in the project Y.Doc map `aiEdits` (id `${msgId}:${path}` → plain object, replaced whole on change): `{ id, msgId, path, blocks: [{ search, replace }], status: 'pending'|'applied'|'rejected'|'failed', by, decidedBy, at }`. Applying (Editor+) edits the file's `Y.Text` in one transaction; a SEARCH that no longer matches exactly → `failed` with a reason, nothing applied.
- `src/ai/` frontend: `edits.js` (pure parse/apply), `markdown.js` (safe markdown → HTML: paragraphs, code fences with language, inline code, bold/italic, lists, links http(s) only with rel=noopener), `panel.js` (`renderAiThread(host, ctx)`), `ai.css`.
- 3D: `src/modeler.js` gains duplicate, grid snap, multi-select, keyboard shortcuts, camera views; `src/scene/io.js` imports OBJ/STL/glTF → GLB and exports GLB/OBJ/STL.
