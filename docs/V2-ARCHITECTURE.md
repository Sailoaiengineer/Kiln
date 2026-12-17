# Kiln v2 architecture and team contracts

Every agent reads this first. Contracts here are fixed: if you need one changed, say so in your report instead of changing it on your own.

## Layout
```
src/                 frontend (Vite, vanilla JS). main.js = app shell; the manager integrates new modules into it.
  api.js             fetch wrapper, token storage, wsUrl()          [foundation, do not edit]
  realtime.js        shared JSON WebSocket /ws: connect, on, send, request, onReconnect   [foundation]
  sync/              Yjs client provider + Monaco binding           [group 2]
  run/               terminal, run panel, live preview              [group 1]
  chat/              chat store + UI                                 [group 3]
  scene/             3D co-editing binding + presence                [group 4]
  modeler.js         Three.js viewport                               [group 4]
server/
  app.js index.js    app factory, static serving, upgrade routing   [foundation]
  lib/               config, db (node:sqlite), http router, ws hub, access (sessions, roles)  [foundation]
  modules/<name>/index.js   export default { name, migrations, init(ctx), close?(ctx) }
  test/helpers.js    boot(), makeUser(), makeProject(), addMember(), wsClient()
```
Run server tests: `cd server && npm test` (node:test). Frontend pure-logic tests: `npm test` at the root (`src/**/*.test.js`, node:test, no DOM).

## Server context (`ctx` passed to init)
- `ctx.db` node:sqlite DatabaseSync. Use prepared statements with `?` params only. `tx(db, fn)` in lib/db.js for transactions.
- `ctx.router.get|post|put|patch|delete(path, handler, { public?, raw?, limit? })`. Handler gets `{ req, res, params, query, body, user, ctx }`, returns JSON or throws `HttpError(status, msg)`. Paths like `/api/projects/:id/files/:path*`.
- `ctx.hub.on(prefix, (client, msg) => result)` JSON events on /ws. `client.user`, `client.send(msg)`, `hub.subscribe(client, topic)`, `hub.publish(topic, msg, exceptClient?)`, `hub.toUser(userId, msg)`, `hub.onClose(fn)`. Check access BEFORE subscribing a client to a topic.
- `ctx.onUpgrade(prefix, (req, socket, head, user, url) => ...)` for extra WebSocket endpoints (user is already authenticated).
- `ctx.services.<module>` cross-module APIs (see below). `ctx.config` (lib/config.js). `ctx.log(level, ...)`.
- Access helpers in lib/access.js: `requireRole(db, projectId, userId, minRole)` (404 if not member, 403 if too low), `roleIn`, `rank`, `newId(prefix)`, `createSession`, `userForToken`, `sha256`.
- Roles: Owner > Admin > Editor > Viewer. Viewer is read-only everywhere (cannot edit files, run code, edit the scene, or post in channels they are not in... Viewers CAN chat). Editor+ can run code.
- Validate every input at the boundary (`str()` helper in lib/http.js). Never log tokens, passwords or API keys.

## Core tables (lib/core-schema.js)
users(id, email, name, title, color, password_hash, created_at) · sessions(token_hash, user_id, created_at, expires_at) · projects(id, name, description, icon, owner_id, created_at) · members(project_id, user_id, role, added_at). Add your own tables through your module's migrations with ids `<module>-NNN`.

## Yjs documents (group 2 owns the server and client provider)
- Endpoint: `ws(s)://host/yjs/<docName>?token=...`, standard y-websocket protocol (y-protocols sync + awareness messages).
- `project:<projectId>` → `doc.getMap('files')`: path (string, e.g. `src/main.py`) → `Y.Text`. Text files only.
- `scene:<projectId>` → `doc.getMap('objects')`: id → `Y.Map` with keys `type` (cube|sphere|cylinder|cone|plane|torus|glb), `name`, `position` [x,y,z], `rotation` [x,y,z] radians, `scale` [x,y,z], `color` '#RRGGBB', `preset` (Standard|Metal|Glass|Matte), `roughness`, `metalness`, `opacity`, `transmission` (numbers 0..1), `assetId` (for glb), `order` (number). Arrays are stored as plain JSON arrays (replace whole value on change).
- Access: member of the project = may connect. Viewer connections are read-only (server drops their document updates, still relays their awareness).
- Awareness local state: `{ user: { id, name, color }, ... }` plus module fields: `cursor` (Monaco, set by y-monaco), `scene: { selection: [ids], dragging: id|null }`.
- `ctx.services.sync`: `getDoc(name) → Promise<Y.Doc>`, `getProjectFiles(projectId) → Promise<Map<path,string>>`, `writeFile(projectId, path, content)`, `deleteFile(projectId, path)`, `onDocUpdate(name, fn)`.
- Client `src/sync/provider.js`: `openDoc(docName) → { doc, awareness, whenSynced: Promise, status(): 'connecting'|'connected'|'offline', onStatus(fn), release() }` (ref-counted; same name returns the same doc). `setLocalUser({ id, name, color })` applies to all awareness instances.

## /ws JSON event names
`<module>.<verb>` for client→server requests (reply `<t>.ok` / `<t>.error` with the same `id`), and server pushes use the same prefix. Reserved prefixes: `run.`, `term.`, `preview.`, `chat.`, `presence.`, `ai.`, `project.`.

## Run service (group 1)
- WS `run.start { projectId, entry, args?: string[] }` → `.ok { runId, language }`; pushes `run.output { runId, stream: 'stdout'|'stderr'|'system', data }`, `run.exit { runId, code, signal, timedOut, durationMs, diagnostics: [{ file, line, column, severity, message }] }`. `run.stdin { runId, data }`, `run.kill { runId }`. Editor+ only.
- WS `term.open { projectId, cols, rows }` → `.ok { termId }`; `term.input { termId, data }`, `term.resize`, `term.close`; pushes `term.output { termId, data }`, `term.exit`. Real shells only with the docker sandbox; in process mode the terminal is a restricted Kiln shell (see run module docs).
- REST `GET /api/run/languages` → `[{ id, name, extensions, available, version }]`.
- Preview: `POST /api/preview/:projectId` → `{ url: '/preview/<capId>/' }` (capability id, expires); `GET /preview/<capId>/<path>` serves current project files with a sandboxing CSP. The frontend iframe uses `sandbox="allow-scripts allow-forms allow-modals"` WITHOUT allow-same-origin, so preview code can never read the Kiln token.
- `ctx.services.run`: `languages()`, `detectLanguage(path)`.
- Sandbox drivers: `docker` (production: no network, memory/CPU/pids limits, read-only image, per-run workdir) and `process` (dev/test only: temp dir, prlimit, timeout, process-group kill, unprivileged uid when root, output cap).

## Chat (group 3)
- Channels belong to a project (`kind: 'channel'`, public or private); DMs are `kind: 'dm'` between users who share at least one project. Messages may have `parentId` (thread reply). Message `kind`: 'text' | 'code' (with `lang`).
- REST under `/api/chat/...`, realtime topic `channel:<id>`; pushes `chat.message`, `chat.message.edited`, `chat.message.deleted`, `chat.typing`, `chat.read`, `chat.channel` (created/updated).

## AI gateway (group 2)
- Provider API keys only (Anthropic, OpenAI). Keys are encrypted at rest (AES-256-GCM, `config.secretKey`), never returned to any client after save (only a masked hint). A key owner grants teammates access with a monthly USD cap; usage is metered per grantee and the gateway refuses calls over the cap. Never accept or store consumer subscription credentials (Claude Pro, ChatGPT Plus): those are licensed to one person.

## UI rules
Keep the v1 look: dark IDE, Inter + JetBrains Mono, amber accent #F97316 with dark text on it, tokens in src/style.css (`--bg-app`, `--bg-panel`, `--bg-elev`, `--bg-sel`, `--border`, `--text`, `--text-2`, `--text-3`, `--accent`, `--accent-ink`, `--accent-soft`, `--online`, `--warn`, `--danger`, `--r-sm`, `--r-md`, `--font`, `--mono` — read them, don't invent new colours). Lucide icons via `icon(name, size)` from src/icons.js (add names there if needed, tell the manager). Every control keyboard reachable with a visible focus ring and aria-label on icon buttons. Escape user content with an `esc()` helper before putting it in innerHTML.
