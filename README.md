# Kiln

Kiln is a code editor that looks and works like VS Code. On its own it is plain: Explorer, Search, Source Control, terminal, run, live preview, and version history. Once you create a project you can invite members; everyone in that project sees live cursors and edits. The automatic Personal workspace stays private: it cannot be shared, and it has no project chat.

This is the plain VS Code edition. The activity bar is Explorer, Search, and Source Control, plus Projects after you have a real project. Team channel UI, the Kiln AI panel, the 3D modeler entry points, and the built-in extensions were removed from the app. Some of those server APIs are still mounted.

## What works

- **Accounts:** email and password sign-up with email verification and password reset. One-click GitHub and Google sign-in once you add your own OAuth keys (see [docs/SIGN-IN-SETUP.md](docs/SIGN-IN-SETUP.md)); the desktop app signs in through your normal browser.
- **Projects and roles:** Owner, Admin, Editor and Viewer. Invite links carry a role. Viewers can read but not edit. The Personal workspace refuses invites, extra members, transfer, and delete.
- **Live co-editing:** files sync through Yjs, so everyone in a created project sees each other's cursors and edits as they type.
- **Editor:** syntax highlighting, file types and icons for 95 languages (every language Monaco ships, plus Haskell, Zig, Nim, OCaml, Erlang, Fortran, Crystal, Groovy, Prolog, TOML and Makefile).
- **Run code:** Python, JavaScript, TypeScript, Rust, C, C++, Go, Java, Ruby, PHP, Bash, C#, F#, Kotlin, Swift, Dart, Lua, Perl, R, Haskell, Elixir, Erlang, Julia, Zig, SQL, Clojure, Groovy, OCaml, Nim, Crystal, Fortran, PowerShell, Racket and Prolog. Press Ctrl+Enter (Cmd+Enter on Mac) or use Run in the menu or command palette. Compiler errors show up as red squiggles and in the Problems tab for every language except SQL (SQLite reports no file position). Format Document (Shift+Alt+F) works for JavaScript, TypeScript, JSON, CSS, HTML, Go, Dart, Swift, Elixir, Zig, Crystal and Nim. The language list and each entry-file rule are in [docs/DEPLOY.md](docs/DEPLOY.md#languages-and-entry-files).
- **Terminal:** a restricted Kiln shell in dev mode, or a real shell inside the container in docker mode. Shared terminals are available when the server has isolation; the desktop local server refuses sharing while it is using the process sandbox.
- **Live preview:** `index.html` and everything it loads, served from a sandboxed origin with interactive console input, clickable `file:line` error links, filters, device presets and Preserve log.
- **Version history:** automatic snapshots after idle edits, on delete/rename and at shutdown, with restore and deleted-file recovery.
- **GitHub sync:** connect GitHub with a fine-grained personal access token (or OAuth when `GITHUB_CLIENT_ID` is set), import a repo as a new project or link an existing one, see changed files with a side-by-side diff, commit and push, and pull with a three-way merge. Conflicts are written with `<<<<<<< Kiln` / `>>>>>>> GitHub` markers. Text files only; binaries and files over 1 MB are skipped and listed.
- **Shared AI (server):** members can connect their own provider API key and grant teammates access with a monthly cap. Kiln refuses a request before it reaches the provider if the cap would be exceeded. Keys are encrypted at rest and never sent back to any browser. The AI panel is not part of the plain editor UI.

## Shared AI and provider terms

Teams share AI through **API keys**, never through someone's personal subscription. Consumer plans such as Claude Pro or ChatGPT Plus are licensed to one person, so Kiln has no way to connect one.

Kiln works with Anthropic (Claude), OpenAI (GPT), Google Gemini, and Mistral through their API keys. Prices per million tokens are listed in the model picker. A server can also offer local models through **Ollama** (`KILN_OLLAMA_URL`): no key and no cost, and grants still apply. See [docs/DEPLOY.md](docs/DEPLOY.md) for the variables.

## Plain VS Code edition

Kiln's editor is meant to look and behave exactly like VS Code (Dark Modern theme, same menus, labels, shortcuts and dialogs). The only differences are Kiln's own features.

- **Removed from the UI:** the team chat and channels, the Kiln AI panel, the 3D modeler entry points, and the built-in extensions (Blender excepted).
- **Kiln adds, only inside a created project:** project members with live cursors. The automatic Personal workspace has none of these.
- **Brand:** a flame watermark in the empty editor.
- **Features added in this edition:** _to be filled in by the integrator._

Keyboard shortcuts are declared in [src/shell/vscode-keymap.js](src/shell/vscode-keymap.js) (VS Code's Windows defaults). `node --test src/shell/vscode-keymap.test.js` fails if a registered command's keys differ from that table, and prints the VS Code shortcuts Kiln does not implement yet. `node --test src/shell/menus-audit.test.js` checks the menu bar (top-level menus, registered commands, separators). `npm run test:desktop` checks that the installer excludes tests, data, databases and screenshots.

Known gaps: New Untitled File is Ctrl+Alt+N (VS Code: Ctrl+N); the command registry supports single key chords only, so VS Code chords such as Ctrl+K Ctrl+S do not work; the Edit shortcuts (undo, copy, find and so on) are handled by Monaco, not by the registry; the list of unimplemented shortcuts is printed by the keymap test.

## Run it

You need Node 22 or newer. For code runs, install the language toolchains you want (dev mode), or Docker (production).

```bash
npm install && (cd server && npm install)
npm run build        # builds the web app into dist/
npm run server       # http://localhost:8787 serves the app, API and realtime sync
```

For UI work with hot reload, run `npm run server` in one terminal and `npm run dev` (http://localhost:5173) in another. Vite forwards API and WebSocket traffic to the server.

Tests: `npm test` (client), `cd server && npm test` (server, several minutes because it compiles and runs real programs in every language), `npm run test:desktop` (desktop app) and `cd server && npm run test:load` (load test, not part of `npm test`).

Desktop app in dev: `npm run build && (cd desktop && npm install) && npm run desktop`. See [docs/DESKTOP.md](docs/DESKTOP.md).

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
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | | Turns on GitHub sign-in and "Connect with GitHub" for repo sync |
| `KILN_MAX_MEMBERS` | `50` | Members allowed per project |
| `KILN_TRUST_PROXY` | off | Set to `1` behind a reverse proxy so rate limits use the real client IP |
| `KILN_DOCKER_RUNTIME` | | Optional container runtime for code runs, such as `runsc` (gVisor) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | | Turns on Google sign-in |
| `KILN_MAIL_TRANSPORT` | `console` (dev), `resend` (production) | Email delivery transport; production refuses to start without Resend settings unless set to `console` |
| `KILN_RESEND_API_KEY` | | Resend API key, required when `KILN_MAIL_TRANSPORT=resend` |
| `KILN_MAIL_FROM` | | Verified Resend sender address, required when `KILN_MAIL_TRANSPORT=resend` |
| `KILN_OLLAMA_URL` | | Optional base URL of a local Ollama server |
| `KILN_OLLAMA_MODELS` | | Optional comma-separated list of Ollama model names to offer |

## How code runs (read before deploying)

- **`docker` (production):** every run gets its own container with no network, a read-only root filesystem, and memory, CPU, process and file-size limits. Pull the images first with `scripts/pull-images.sh` (about 32 GB on disk; the list is in the script).
- **`process` (dev only):** runs the host's toolchains with resource limits, and as the `nobody` user when the server runs as root. It does **not** isolate the filesystem or network, so only use it on your own machine. The server listens on localhost by default for this reason, and warns if you expose it.
- When the server runs as root in process mode, the `nobody` user must be able to enter every folder above `KILN_DATA`. If it can't, the server prints a warning at startup naming the folder.

## Project layout

| Path | What it does |
| --- | --- |
| `server/` | Node server: `lib/` (config, db, HTTP, WebSocket hub), `modules/` (auth, projects, sync, chat, ai, run, scene, github, history), `test/load/` (50-user load test) |
| `src/main.js` | App shell, routing and every screen |
| `src/editor.js` | Monaco setup and the Kiln theme |
| `src/sync/` | Yjs client and the Monaco binding |
| `src/run/` | Run panel, terminal, problems and live preview |
| `src/history/` | Version history panel |
| `src/scm/` | Source control page and GitHub import dialog |
| `src/shell/` | VS Code-style menus, keymap, palette, layout |
| `desktop/` | Electron desktop app and installer config |
| `docs/V2-ARCHITECTURE.md`, `docs/V3-PLAN.md` | Server, realtime and v3 contracts |

## Credits

- Icons: [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, CC BY 4.0. Lucide icons, ISC. Kiln is not affiliated with or endorsed by Microsoft. See [NOTICE](NOTICE).

## License

[MIT](LICENSE)
