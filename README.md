# Kiln

Kiln is a collaborative workspace for small game and 3D teams. You code together with live cursors, run code in 11 languages, chat in channels and threads, share one AI assistant that everyone can see, and build 3D scenes together, all in one project.

**This is v2:** a real Node server with accounts, a database and realtime sync. The v1 clickable prototype lives on in the UI.

![Code, run output and the chat panel](docs/run.png)
![3D modeler beside the code, synced live between two browsers](docs/modeler.png)
![Channels and threads](docs/chat.png)
![Live preview of the project's index.html](docs/preview.png)

## What works

- **Accounts:** email and password sign-up. GitHub and Google sign-in turn on when you set their OAuth keys.
- **Projects and roles:** Owner, Admin, Editor and Viewer. Invite links carry a role. Viewers can read but not edit.
- **Live co-editing:** files sync through Yjs, so everyone sees each other's cursors and edits as they type.
- **Run code:** Python, JavaScript, TypeScript, Rust, C, C++, Go, Java, Ruby, PHP and Bash. Press Ctrl+Enter (Cmd+Enter on Mac) or click Run. Compiler errors show up as red squiggles and in the Problems tab.
- **Terminal:** a restricted Kiln shell in dev mode, or a real shell inside the container in docker mode.
- **Live preview:** `index.html` and everything it loads, served from a sandboxed origin with the page console forwarded to Kiln.
- **Chat:** channels, threads, DMs, @mentions, edits, unread badges.
- **Shared AI:** members connect their own provider **API key** and grant teammates access with a monthly cap. Kiln refuses a request before it reaches the provider if the cap would be exceeded. Keys are encrypted at rest and never sent back to any browser.
- **3D co-editing:** primitives, move/rotate/scale, materials, undo, a GLB asset library, and live selection locks so two people don't drag the same object.

## Shared AI and provider terms

Teams share AI through **API keys**, never through someone's personal subscription. Consumer plans such as Claude Pro or ChatGPT Plus are licensed to one person, so Kiln has no way to connect one.

## Run it

You need Node 22 or newer. For code runs, install the language toolchains you want (dev mode), or Docker (production).

```bash
npm install && (cd server && npm install)
npm run build        # builds the web app into dist/
npm run server       # http://localhost:8787 serves the app, API and realtime sync
```

For UI work with hot reload, run `npm run server` in one terminal and `npm run dev` (http://localhost:5173) in another. Vite forwards API and WebSocket traffic to the server.

Tests: `npm test` (client) and `cd server && npm test` (server, about 5 minutes because it compiles and runs real programs in every language).

## Configuration

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `8787` | HTTP port |
| `HOST` | `127.0.0.1` (dev), `0.0.0.0` (production) | Address to listen on |
| `NODE_ENV` | | Set to `production` for real deployments |
| `KILN_DB` | `kiln.db` | SQLite database file |
| `KILN_DATA` | `data` | Run workspaces and uploaded 3D assets |
| `KILN_PUBLIC_URL` | `http://localhost:5173` | Public URL, used in invite links and OAuth redirects |
| `KILN_SECRET_KEY` | generated in dev | 64 hex characters (32 bytes) that encrypt saved API keys. **Required in production.** Generate one with `openssl rand -hex 32` |
| `KILN_SANDBOX` | `process` (dev), `docker` (production) | How user code runs, see below |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | | Turns on GitHub sign-in |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | | Turns on Google sign-in |

## How code runs (read before deploying)

- **`docker` (production):** every run gets its own container with no network, a read-only root filesystem, and memory, CPU, process and file-size limits. Pull the images first: `python:3.12-slim node:22-slim rust:1-slim gcc:14 golang:1.24 eclipse-temurin:21 ruby:3.3-slim php:8.3-cli bash:5`.
- **`process` (dev only):** runs the host's toolchains with resource limits, and as the `nobody` user when the server runs as root. It does **not** isolate the filesystem or network, so only use it on your own machine. The server listens on localhost by default for this reason, and warns if you expose it.
- When the server runs as root in process mode, the `nobody` user must be able to enter every folder above `KILN_DATA`. If it can't, the server prints a warning at startup naming the folder.

## Project layout

| Path | What it does |
| --- | --- |
| `server/` | Node server: `lib/` (config, db, HTTP, WebSocket hub), `modules/` (auth, projects, sync, chat, ai, run, scene) |
| `src/main.js` | App shell, routing and every screen |
| `src/editor.js` | Monaco setup and the Kiln theme |
| `src/sync/` | Yjs client and the Monaco binding |
| `src/run/` | Run panel, terminal, problems and live preview |
| `src/chat/` | Chat store, channel list, messages, threads, composer |
| `src/scene/` | 3D scene sync, presence and locks, asset library |
| `src/modeler.js` | Three.js viewport, primitives, gizmos, materials, GLB export |
| `docs/V2-ARCHITECTURE.md` | Server and realtime contracts |

## Roadmap

- **v2 (this):** real backend, live code and 3D co-editing, run code, chat, shared AI gateway.
- **Next:** GitHub sync, voice calls, desktop app, teams up to 50.

## License

[MIT](LICENSE)
