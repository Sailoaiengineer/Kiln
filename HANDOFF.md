# Kiln handoff (updated 2026-12-31, extensions)

**Kiln Code (VSCodium-based, installed at %LOCALAPPDATA%\Programs\Kiln Code):** its leftover VSCodium logos (exe/taskbar icon, empty-editor watermark, code-icon.svg, code.ico) are replaced by `kiln-code/Apply-Kiln-Logos.ps1` in the project files; re-run it after Kiln Code updates.

**Latest change (2026-12-31):** extensions in the desktop app, branch `extensions`, not merged into `main`. See the Extensions section below, and [HANDOFF-EXTENSIONS.md](HANDOFF-EXTENSIONS.md) for the test results and the remaining steps. The app's own editor is still used everywhere else.

**Earlier change (2026-12-24):** every place that could show a non-Kiln logo now shows the flame: browser-tab favicon (`public/favicon.svg`), window and taskbar icon (`icon:` on both windows, AppUserModelId `dev.kiln.app`), the About box, and the Desktop/Start shortcuts (installer sets `IconLocation` to `resources\icon.ico`). `icon.png` and `icon.ico` ship in the app's resources. The `Kiln.exe` icon itself was already the flame. Code: `kiln-plain.bundle`, branch `icons` (on top of `plain`). Tests: client 258, desktop 253 pass. Windows build `Kiln-0.4.0-win.zip` (SHA-256 3432ab88...5848) is split into 7 parts with `Install-Kiln.cmd`.

# Handoff

Notes for whoever takes over the code next. Start with [README.md](README.md).

## Plain VS Code edition

Kiln's editor is meant to look and behave exactly like VS Code (Dark Modern theme, same menus, labels, shortcuts and dialogs). In the desktop app with a project on This computer it is VS Code's own editor, so it is the same code; elsewhere Kiln's editor copies it. The only differences are Kiln's own features.

- **Removed:** the team chat and channels, the Kiln AI panel, the Run and Preview buttons on the run bar, the 3D modeler entry points, and the built-in extensions (Blender excepted). VS Code's extension system is only in the desktop app with This computer; see Extensions below.
- **Kiln adds, only inside a created project:** project members with live cursors and project chat, and shared AI (each member connects their own API key and grants teammates a monthly cap). The automatic Personal workspace has none of these.
- **Brand:** a flame watermark in the empty editor.
- **Features added in this edition:**
  - **Extensions (desktop app, This computer only):** VS Code extensions from Open VSX, with the Extensions view on the activity bar. See Extensions below.
  - _Other features: to be filled in by the integrator._

Keyboard shortcuts are declared in [src/shell/vscode-keymap.js](src/shell/vscode-keymap.js) (VS Code's Windows defaults). `node --test src/shell/vscode-keymap.test.js` fails if a registered command's keys differ from that table, and prints the VS Code shortcuts Kiln does not implement yet. `node --test src/shell/menus-audit.test.js` checks the menu bar (top-level menus, registered commands, separators). `npm run test:desktop` checks that the installer excludes tests, data, databases and screenshots.

Known gaps: New Untitled File is Ctrl+Alt+N (VS Code: Ctrl+N); the command registry supports single key chords only, so VS Code chords such as Ctrl+K Ctrl+S do not work; the Edit shortcuts (undo, copy, find and so on) are handled by Monaco, not by the registry; the list of unimplemented shortcuts is printed by the keymap test.

## Extensions (branch `extensions`)

**Which editor runs.** `src/vscode/start.js` decides. If `window.kilnDesktop` is set (only the desktop app sets it, through `desktop/preload.cjs`) and the server answers `POST /api/projects/:id/exthost`, it loads `src/vscode/workbench.js`: VS Code's editor, side views and extension system. Otherwise it loads `src/editor.js` (Kiln's Monaco editor) and the Extensions view shows why extensions are off. `workbench.js` is only imported from `start.js`, so a browser never fetches it; the self-contained page (`vite.app.config.js`) replaces it with a stub (`kiln-no-vscode` plugin).

**Server side.** `server/modules/exthost/index.js` runs only when the desktop app sets `config.extHost` (in `desktop/main.js`). It starts VSCodium's extension server from the engine folder on 127.0.0.1 behind a random token (passed by file, not on the command line), and needs the Editor role. `mirror.js` keeps each project and a folder on disk in step, both ways: each side is compared with the last synced hash, and when both changed Kiln's text wins and the disk text goes to Version History.

**Versions must match.** `@codingame/monaco-vscode-*` 33.0.9 and the VSCodium engine 1.121.03429 are both built from VS Code 1.121.0. Update both together or neither. The engine version, commit and SHA-256 are in `desktop/scripts/fetch-engine.mjs`.

**The engine.** `cd desktop && npm run fetch-engine` downloads the Windows x64 engine into `desktop/engine` (ignored by git), checks its SHA-256 before unpacking and does nothing if the right version is already there. `npm run dist:win` runs it first. `build.win.extraResources` copies it to `resources\engine`, where `desktop/main.js` looks in a packaged app; in dev it looks in `desktop/engine`. It is in `win.extraResources`, not the top-level list, because it is a Windows-only build. If the folder is missing, electron-builder only warns, and the installed app says "The extension engine is missing". `desktop/test/fetch-engine.test.js` tests the script; its unpack tests run only when `KILN_ENGINE_TARBALL` points at the downloaded tarball.

**Environment variables (desktop only).** `KILN_ENGINE_DIR` replaces the engine folder. `KILN_PROJECTS_DIR` replaces the project folder root (default: `Kiln Projects` in the home folder).

**Store and defaults.** The gallery is Open VSX (in `src/vscode/workbench.js`). Auto-update, recommendations and telemetry are off (`DEFAULTS`). The bottom panel and secondary side bar are hidden. [docs/extensions-shortlist.md](docs/extensions-shortlist.md) lists AI and language extensions checked against VS Code 1.121.0.

**Dev server.** `vite.config.js` `optimizeDeps.exclude` lists `@codingame/monaco-vscode-api`, `-editor-api`, `-view-common-service-override` and `-theme-defaults-default-extension`. Without the last two, dev mode cannot find the theme's file icons and the webview service worker returns 404. The production build does not need this.

**Real-app test.** `desktop/test-e2e/drive.mjs` starts the desktop app with a throwaway profile and drives it over the DevTools protocol (Windows; not part of `npm test`). `node desktop/test-e2e/drive.mjs <work folder> ext` also installs the small test extension in `desktop/test-e2e/test-extension`.

**Restart command (Windows).** `cd desktop; npm run restart:kiln` runs `desktop/scripts/restart-kiln.ps1`: it finds the installed Kiln (registry, `C:\Program Files\Kiln`, `%LOCALAPPDATA%\Programs\Kiln`), closes only processes whose exe is inside that folder, forces what is still running after 10 seconds, and starts it again. Options after `--`: `-NoStart`, `-Path <folder>`, `-All` (also copies in other install folders), `-TimeoutSeconds <n>`.

**Where data lives (desktop, Windows).** `%APPDATA%\Kiln\extensions\` (installed extensions in `extensions`, the engine's data in `data`, the folder sync state in `mirrors`, and the connection `token` while the engine runs), and project folders in `%USERPROFILE%\Kiln Projects\`. `docs/DESKTOP.md` "Where data lives" does not list either yet.
