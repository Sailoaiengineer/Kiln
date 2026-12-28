# History

What each version added. The current state of the app is in the [README](../README.md).

## New in v4

- **Team channels, complete:** browse and join public channels, leave them (`#general` stays), edit channel name and topic, view members, and add or remove people in private channels.
- **Shared terminals:** share a terminal as view-only or allow editors to type; teammates get the last 64 KB of output and viewer restrictions are enforced on every keystroke.
- **Version history and rollback:** automatic snapshots after idle edits, on delete/rename and at shutdown, with side-by-side diff, undoable restore, and deleted-file recovery.
- **Email verification and password reset:** verification links on sign-up, unverified banner, forgot-password flow that signs out existing sessions on reset, and verified-email OAuth account linking.
- **More AI providers:** Google Gemini, Mistral (BYOK with the same grants and caps), and local Ollama models via `KILN_OLLAMA_URL`.
- **Preview debugging:** interactive console input, clickable `file:line` error links, level filters, repeat grouping, failed `fetch`/XHR logging, device sizes and Preserve log.

## New in v3

- **GitHub sync:** connect GitHub with a fine-grained personal access token (or OAuth when `GITHUB_CLIENT_ID` is set), import a repo as a new project or link an existing one, see changed files with a side-by-side diff, commit and push, and pull with a three-way merge. Conflicts are written with `<<<<<<< Kiln` / `>>>>>>> GitHub` markers. Text files only; binaries and files over 1 MB are skipped and listed.
- **Desktop app** (`desktop/`, Electron): runs Kiln locally with the server built in (your data stays on your computer), or connects to a team server. Opens `kiln://invite/...` links. See [docs/DESKTOP.md](DESKTOP.md).
- **Teams of 50:** member cap (`KILN_MAX_MEMBERS`), per-user and per-IP rate limits, login lockout, WebSocket heartbeats, backpressure and frame limits, batched cursor updates. The load test (`cd server && npm run test:load`) runs 50 members typing, chatting, dragging 3D objects and moving cursors at once; results in [docs/LOAD-TEST.md](LOAD-TEST.md).
- **Production:** the Docker sandbox is tested end to end in all 34 languages, with a real terminal inside a container. `Dockerfile` and `docker-compose.yml` deploy the server; read [docs/DEPLOY.md](DEPLOY.md) first. A security review and its fixes are in [docs/SECURITY-REVIEW.md](SECURITY-REVIEW.md).
- **Shared AI:** answers stream in as they're written, you can attach up to 5 files as context, and the AI can propose file edits that show up as diff cards any Editor can apply or reject. Billing stays exact even when someone presses Stop.
- **3D modeler:** multi-select (Shift-click), duplicate (Ctrl+D), grid and angle snapping, keyboard shortcuts, front/right/top and orthographic views, drop to ground, import OBJ/STL/glTF into the asset library, export the scene as GLB, OBJ or STL.

## Plain VS Code edition

Kiln's editor is meant to look and behave exactly like VS Code (Dark Modern theme, same menus, labels, shortcuts and dialogs). The only differences are Kiln's own features.

- **Removed:** the team chat and channels, the Kiln AI panel, the Run and Preview buttons on the run bar, and the 3D modeler entry points.
- **Kiln adds, only inside a created project:** project members with live cursors and project chat, and shared AI (each member connects their own API key and grants teammates a monthly cap). The automatic Personal workspace has none of these.
- **Brand:** a flame watermark in the empty editor.

Keyboard shortcuts are declared in [src/shell/vscode-keymap.js](../src/shell/vscode-keymap.js) (VS Code's Windows defaults). `node --test src/shell/vscode-keymap.test.js` fails if a registered command's keys differ from that table, and prints the VS Code shortcuts Kiln does not implement yet. `node --test src/shell/menus-audit.test.js` checks the menu bar (top-level menus, registered commands, separators). `npm run test:desktop` checks that the installer excludes tests, data, databases and screenshots.

Known gaps: the Edit shortcuts (undo, copy, find and so on) are handled by Monaco, not by the registry; the list of unimplemented shortcuts is printed by the keymap test.

## Roadmap

- **v2:** real backend, live code and 3D co-editing, run code, chat, shared AI gateway.
- **v3:** GitHub sync, desktop app, teams up to 50, production hardening, AI file edits, 3D modeler tools.
- **v4 (this):** complete team channels, shared two-way terminals, version history, email verification and password reset, Gemini/Mistral/Ollama providers, preview debugging.
- **Next:** voice calls, NVIDIA and Cursor providers, terminal width sync, signed Mac and Windows installers.
