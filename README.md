# Kiln

Kiln is a code editor that looks and works like VS Code. On its own it is plain: Explorer, Search, Source Control, terminal, run. In the desktop app with a project on This computer, the editor is VS Code's own and extensions are available (see [Extensions](#extensions)). Once you create a project you can invite members (live cursors) and share your AI API key with them under per-member caps. (The chat, built-in extensions and 3D modeler UI were removed from the app in the plain-VS-Code edition; some server endpoints for them remain.)

**This is v4:** complete team channels, shared two-way terminals, automatic version history and rollback, email verification and password reset, Google Gemini, Mistral and Ollama AI providers, and preview console debugging — built on top of the v3 GitHub sync, desktop app, 50-member scaling, shared AI edits and 3D modeler.

![Code, run output and the chat panel](docs/run.png)
![3D modeler beside the code, synced live between two browsers](docs/modeler.png)
![Channels and threads](docs/chat.png)
![Live preview of the project's index.html](docs/preview.png)
![Source control: connect GitHub with a fine-grained token](docs/scm.png)
![Shared AI with file context and edit proposals](docs/ai.png)

## What works

- **Accounts:** email and password sign-up with email verification and password reset. One-click GitHub and Google sign-in once you add your own OAuth keys (see [docs/SIGN-IN-SETUP.md](docs/SIGN-IN-SETUP.md)); the desktop app signs in through your normal browser.
- **Projects and roles:** Owner, Admin, Editor and Viewer. Invite links carry a role. Viewers can read but not edit.
- **Live co-editing:** files sync through Yjs, so everyone sees each other's cursors and edits as they type.
- **Editor:** syntax highlighting, file types and icons for 95 languages (every language Monaco ships, plus Haskell, Zig, Nim, OCaml, Erlang, Fortran, Crystal, Groovy, Prolog, TOML and Makefile). In the browser and on team servers this is Kiln's Monaco editor; in the desktop app with This computer, VS Code's own grammars and file icons do the highlighting.
- **Run code:** Python, JavaScript, TypeScript, Rust, C, C++, Go, Java, Ruby, PHP, Bash, C#, F#, Kotlin, Swift, Dart, Lua, Perl, R, Haskell, Elixir, Erlang, Julia, Zig, SQL, Clojure, Groovy, OCaml, Nim, Crystal, Fortran, PowerShell, Racket and Prolog. Press Ctrl+Enter (Cmd+Enter on Mac) or click Run. Compiler errors show up as red squiggles and in the Problems tab for every language except SQL (SQLite reports no file position). Format Document (Shift+Alt+F) works for JavaScript, TypeScript, JSON, CSS, HTML, Go, Dart, Swift, Elixir, Zig, Crystal and Nim. The language list and each entry-file rule are in [docs/DEPLOY.md](docs/DEPLOY.md#languages-and-entry-files).
- **Terminal:** a restricted Kiln shell in dev mode, or a real shell inside the container in docker mode, with optional two-way sharing (view-only or editors can type).
- **Live preview:** `index.html` and everything it loads, served from a sandboxed origin with interactive console input, clickable `file:line` error links, filters, device presets and Preserve log.
- **Chat:** public and private channels (browse, join, leave, topics, member management), threads, DMs, @mentions, edits and unread badges.
- **Shared AI:** members connect their own provider **API key** and grant teammates access with a monthly cap. Kiln refuses a request before it reaches the provider if the cap would be exceeded. Keys are encrypted at rest and never sent back to any browser.
- **3D co-editing:** primitives, move/rotate/scale, materials, undo, a GLB asset library, and live selection locks so two people don't drag the same object.

## New in v4

- **Team channels, complete:** browse and join public channels, leave them (`#general` stays), edit channel name and topic, view members, and add or remove people in private channels.
- **Shared terminals:** share a terminal as view-only or allow editors to type; teammates get the last 64 KB of output and viewer restrictions are enforced on every keystroke.
- **Version history and rollback:** automatic snapshots after idle edits, on delete/rename and at shutdown, with side-by-side diff, undoable restore, and deleted-file recovery.
- **Email verification and password reset:** verification links on sign-up, unverified banner, forgot-password flow that signs out existing sessions on reset, and verified-email OAuth account linking.
- **More AI providers:** Google Gemini, Mistral (BYOK with the same grants and caps), and local Ollama models via `KILN_OLLAMA_URL`.
- **Preview debugging:** interactive console input, clickable `file:line` error links, level filters, repeat grouping, failed `fetch`/XHR logging, device sizes and Preserve log.
- See [docs/V4-NOTES.md](docs/V4-NOTES.md) for upgrade notes and known limits.

## New in v3

- **GitHub sync:** connect GitHub with a fine-grained personal access token (or OAuth when `GITHUB_CLIENT_ID` is set), import a repo as a new project or link an existing one, see changed files with a side-by-side diff, commit and push, and pull with a three-way merge. Conflicts are written with `<<<<<<< Kiln` / `>>>>>>> GitHub` markers. Text files only; binaries and files over 1 MB are skipped and listed.
- **Desktop app** (`desktop/`, Electron): runs Kiln locally with the server built in (your data stays on your computer), or connects to a team server. Opens `kiln://invite/...` links. See [docs/DESKTOP.md](docs/DESKTOP.md).
- **Teams of 50:** member cap (`KILN_MAX_MEMBERS`), per-user and per-IP rate limits, login lockout, WebSocket heartbeats, backpressure and frame limits, batched cursor updates. The load test (`cd server && npm run test:load`) runs 50 members typing, chatting, dragging 3D objects and moving cursors at once; results in [docs/LOAD-TEST.md](docs/LOAD-TEST.md).
- **Production:** the Docker sandbox is tested end to end in all 34 languages, with a real terminal inside a container. `Dockerfile` and `docker-compose.yml` deploy the server; read [docs/DEPLOY.md](docs/DEPLOY.md) first. A security review and its fixes are in [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md).
- **Shared AI:** answers stream in as they're written, you can attach up to 5 files as context, and the AI can propose file edits that show up as diff cards any Editor can apply or reject. Billing stays exact even when someone presses Stop.
- **3D modeler:** multi-select (Shift-click), duplicate (Ctrl+D), grid and angle snapping, keyboard shortcuts, front/right/top and orthographic views, drop to ground, import OBJ/STL/glTF into the asset library, export the scene as GLB, OBJ or STL.

## Extensions

Extensions work in one place: the Kiln desktop app, with the project on **This computer**. There the editor is VS Code's own workbench, and the Extensions view shows installed extensions and the store. Everywhere else (the browser, a team server, or a team server opened in the desktop app) the editor is Kiln's own, and the Extensions view says why extensions are off.

| Where you use Kiln | Editor | Extensions |
| --- | --- | --- |
| Desktop app, This computer | VS Code's editor and workbench | Yes |
| Desktop app, team server | Kiln's editor | No |
| Browser, any server | Kiln's editor | No |

- **Store:** Open VSX (`open-vsx.org`). Installing needs internet access. Extensions published only to Microsoft's marketplace are not available. Automatic updates and extension recommendations are off.
- **Project folder:** each project is also a folder on disk, named `<project name>-<project id>`, in `Kiln Projects` inside your home folder (`%USERPROFILE%\Kiln Projects` on Windows). Changes sync both ways while the project is open in the editor. Some things stay on your computer and are not shared with the team: folders named `node_modules`, `__pycache__`, `venv` and `target`, dot-folders other than `.github` and `.vscode`, `.env` and `.env.*` files, `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials`, SSH keys (`id_rsa`, `id_ed25519`, `id_ecdsa`) and `.pem`, `.pfx` and `.p12` files. They do not show in Kiln's Explorer. To use another folder, set `KILN_PROJECTS_DIR` before you start the app.
- **Extension data:** the `extensions` folder inside the app's data folder. On Windows that is `%APPDATA%\Kiln\extensions\`; on macOS `~/Library/Application Support/Kiln/extensions/`; on Linux `~/.config/Kiln/extensions/`. Installed extensions are in `extensions\`, the engine's data in `data\`, and the folder sync state in `mirrors\`.
- **Uninstall one extension:** in the Extensions view, open the extension and choose Uninstall. This is VS Code's own command. It has not been tested in this build.
- **Remove every extension:** quit Kiln, then delete the `extensions` folder above. Project folders are not touched; delete them yourself if you want them gone.
- **Not supported:**
  - Extensions in the browser or on a team server.
  - Any store other than Open VSX.
  - VS Code's bottom panel (terminal, problems, output) and secondary side bar. Kiln's own terminal and Run button are used instead.
  - Sandboxing. An extension runs with your user's rights and can read, change and run anything you can. Install only extensions you trust.
- If the extension engine is missing from the app, the Extensions view shows the reason and the editor falls back to Kiln's own.
- **The engine:** VSCodium's extension server 1.121.03429 for Windows x64, built from VS Code 1.121.0, the same VS Code version as the `@codingame/monaco-vscode-*` 33.0.9 packages. Update both together or neither. `npm run dist:win` in `desktop` runs `npm run fetch-engine` first, which downloads it into `desktop/engine` (not in git), checks its SHA-256 and does nothing if it is already there; the installer ships it in `resources\engine`. Other platforms have no engine yet. For development, `KILN_ENGINE_DIR` points the app at another engine folder.
- **Restart the installed app:** `cd desktop; npm run restart:kiln` (Windows PowerShell). It stops only processes that run from the Kiln install folder, then starts Kiln again. `npm run restart:kiln -- -NoStart` only stops it.
- A list of AI and language extensions checked on Open VSX against VS Code 1.121.0 is in [docs/extensions-shortlist.md](docs/extensions-shortlist.md).

## Shared AI and provider terms

Teams share AI through **API keys**, never through someone's personal subscription. Consumer plans such as Claude Pro or ChatGPT Plus are licensed to one person, so Kiln has no way to connect one.

Kiln works with Anthropic (Claude), OpenAI (GPT), Google Gemini, and Mistral through their API keys. Prices per million tokens are listed in the model picker. A server can also offer local models through **Ollama** (`KILN_OLLAMA_URL`): no key and no cost, and grants still apply. See [docs/DEPLOY.md](docs/DEPLOY.md) for the variables.

## Plain VS Code edition

Kiln's editor is meant to look and behave exactly like VS Code (Dark Modern theme, same menus, labels, shortcuts and dialogs). In the desktop app with This computer it is VS Code's own editor, so it is the same code; elsewhere Kiln's editor copies it. The only differences are Kiln's own features.

- **Removed:** the team chat and channels, the Kiln AI panel, the Run and Preview buttons on the run bar, the 3D modeler entry points, and the built-in extensions (Blender excepted). VS Code's extension system is only in the desktop app with This computer; see [Extensions](#extensions).
- **Kiln adds, only inside a created project:** project members with live cursors and project chat, and shared AI (each member connects their own API key and grants teammates a monthly cap). The automatic Personal workspace has none of these.
- **Brand:** a flame watermark in the empty editor.
- **Features added in this edition:**
  - **Extensions (desktop app, This computer only):** VS Code extensions from Open VSX, with the Extensions view on the activity bar (Ctrl+Shift+X). See [Extensions](#extensions).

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

Desktop app in dev: `npm run build && (cd desktop && npm install) && npm run desktop`.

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
| `server/` | Node server: `lib/` (config, db, HTTP, WebSocket hub), `modules/` (auth, projects, sync, chat, ai, run, scene, github, history, extensions, exthost), `test/load/` (50-user load test) |
| `src/main.js` | App shell, routing and every screen |
| `src/editor.js` | Monaco setup and the Kiln theme: the editor in the browser and on team servers |
| `src/vscode/` | VS Code's editor, side views and extensions for the desktop app with This computer. `start.js` chooses between it and `src/editor.js` |
| `server/modules/exthost/` | Starts the extension engine and keeps each project's folder on disk in step with the project (desktop app only) |
| `src/sync/` | Yjs client and the Monaco binding |
| `src/run/` | Run panel, terminal, problems and live preview |
| `src/chat/` | Chat store, channel list, messages, threads, composer |
| `src/scene/` | 3D scene sync, presence and locks, asset library |
| `src/modeler.js` | Three.js viewport, primitives, gizmos, multi-select, snapping, views, shortcuts |
| `src/scm/` | Source control page and GitHub import dialog |
| `src/ai/` | Shared AI panel, streaming, markdown, file edit proposals |
| `desktop/` | Electron desktop app and installer config. `scripts/fetch-engine.mjs` downloads the extension engine, `scripts/restart-kiln.ps1` restarts the installed app, `test-e2e/` holds the real-app test driver |
| `docs/V2-ARCHITECTURE.md`, `docs/V3-PLAN.md` | Server, realtime and v3 contracts |

## Roadmap

- **v2:** real backend, live code and 3D co-editing, run code, chat, shared AI gateway.
- **v3:** GitHub sync, desktop app, teams up to 50, production hardening, AI file edits, 3D modeler tools.
- **v4 (this):** complete team channels, shared two-way terminals, version history, email verification and password reset, Gemini/Mistral/Ollama providers, preview debugging.
- **Next:** voice calls, NVIDIA and Cursor providers, terminal width sync, signed Mac and Windows installers.

## Credits

- Icons: [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, CC BY 4.0. Lucide icons, ISC. Kiln is not affiliated with or endorsed by Microsoft. See [NOTICE](NOTICE).
- Desktop editor and extensions: Code - OSS (microsoft/vscode), CodinGame's `@codingame/monaco-vscode-*` packages, and VSCodium's extension server with its Node.js, all MIT. See [NOTICE](NOTICE).

## License

[MIT](LICENSE)
