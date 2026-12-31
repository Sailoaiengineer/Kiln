# Kiln handoff (updated 2026-12-31, extensions)

**Kiln Code (VSCodium-based, installed at %LOCALAPPDATA%\Programs\Kiln Code):** its leftover VSCodium logos (exe/taskbar icon, empty-editor watermark, code-icon.svg, code.ico) are replaced by `kiln-code/Apply-Kiln-Logos.ps1` in the project files; re-run it after Kiln Code updates.

**Latest change (2026-12-31):** extensions in the desktop app, branch `extensions`, not merged. Details in the Extensions section below. The app's own editor is still the default everywhere else.

**Earlier change (2026-12-24):** every place that could show a non-Kiln logo now shows the flame: browser-tab favicon (`public/favicon.svg`), window and taskbar icon (`icon:` on both windows, AppUserModelId `dev.kiln.app`), the About box, and the Desktop/Start shortcuts (installer sets `IconLocation` to `resources\icon.ico`). `icon.png` and `icon.ico` ship in the app's resources. The `Kiln.exe` icon itself was already the flame. Code: `kiln-plain.bundle`, branch `icons` (on top of `plain`). Tests: client 258, desktop 253 pass. Windows build `Kiln-0.4.0-win.zip` (SHA-256 3432ab88...5848) is split into 7 parts with `Install-Kiln.cmd`.

# Handoff

Notes for whoever takes over the code next. Start with [README.md](README.md).

## Plain VS Code edition

Kiln's editor is meant to look and behave exactly like VS Code (Dark Modern theme, same menus, labels, shortcuts and dialogs). The only differences are Kiln's own features. In the desktop app with a project on This computer, the editor is VS Code's own workbench, so the difference is only in what Kiln adds.

- **Removed:** the team chat and channels, the Kiln AI panel, the Run and Preview buttons on the run bar, the 3D modeler entry points, and the built-in extensions (Blender excepted). VS Code's extension system is only in the desktop app with This computer; see Extensions below.
- **Kiln adds, only inside a created project:** project members with live cursors and project chat, and shared AI (each member connects their own API key and grants teammates a monthly cap). The automatic Personal workspace has none of these.
- **Brand:** a flame watermark in the empty editor.
- **Features added in this edition:**
  - **Extensions (desktop app, This computer only):** VS Code's extensions from Open VSX, with the Extensions view on the activity bar. See the Extensions section.
  - _Other features: to be filled in by the integrator._

Keyboard shortcuts are declared in [src/shell/vscode-keymap.js](src/shell/vscode-keymap.js) (VS Code's Windows defaults). `node --test src/shell/vscode-keymap.test.js` fails if a registered command's keys differ from that table, and prints the VS Code shortcuts Kiln does not implement yet. `node --test src/shell/menus-audit.test.js` checks the menu bar (top-level menus, registered commands, separators). `npm run test:desktop` checks that the installer excludes tests, data, databases and screenshots.

Known gaps: New Untitled File is Ctrl+Alt+N (VS Code: Ctrl+N); the command registry supports single key chords only, so VS Code chords such as Ctrl+K Ctrl+S do not work; the Edit shortcuts (undo, copy, find and so on) are handled by Monaco, not by the registry; the list of unimplemented shortcuts is printed by the keymap test.

## Extensions (branch `extensions`)

**Which editor runs.** `src/vscode/start.js` decides. If `window.kilnDesktop` is set (only the desktop app sets it, through `desktop/preload.cjs`) and the server answers `POST /api/projects/:id/exthost`, it loads `src/vscode/workbench.js`, which is VS Code's editor, side views and extension system. Otherwise it loads `src/editor.js` (Kiln's Monaco editor) and sets `hostError`, which the Extensions view shows. `workbench.js` is only imported from `start.js`, so it is never fetched outside the desktop app.

**Server side.** `server/modules/exthost/index.js` runs only when the desktop app sets `config.extHost` (`desktop/main.js:203`). It starts VSCodium's extension server from the engine folder on 127.0.0.1 with a random token. It needs the Editor role. `mirror.js` keeps each project's Y.Doc and a folder on disk in step: each side is compared with the last synced hash, and when both changed the Kiln text wins and the disk text goes to Version History.

**Environment variables (desktop only).** `KILN_ENGINE_DIR` replaces the engine folder (default: `desktop/engine` in dev, `resources\engine` when packaged). `KILN_PROJECTS_DIR` replaces the project folder root (default: `Kiln Projects` in the home folder).

**Gap before shipping: the engine is not packaged.** `desktop/package.json` `extraResources` copies `build`, `dist`, `server` and `server/node_modules` only. Nothing in the repo creates `desktop/engine`, and the repo has no engine folder. In a packaged app, and in `npm run desktop` unless `KILN_ENGINE_DIR` points at an engine, `startEngine` returns 503 "The extension engine is missing. Reinstall Kiln to use extensions." (`server/modules/exthost/index.js:24`). The editor then falls back to Kiln's own and the Extensions view shows that message. Before release: add the engine to `extraResources` (or a build step that fetches it), then test that it starts from the installed app.

**Store and defaults.** The gallery is Open VSX (`src/vscode/workbench.js:88`). Auto-update, recommendations and telemetry are off (`DEFAULTS`). The bottom panel and secondary side bar are hidden (`layout.setPartHidden`).

**Where the bytes go.**
- Normal build (`vite.config.js`, used by the desktop app and by hosted servers): `dist/assets` contains `workbench-*.js` (about 11.9 MB, 3.0 MB gzip) with its CSS and `onig.wasm`. The entry chunk has no static import of it, and a browser never requests it, because `start.js` only imports it when `window.kilnDesktop` is set. Nothing to change here.
- Self-contained page (`vite.app.config.js`, output `dist-app`): the chunk is emitted too, and the page can never use it. Output grew from 17.5 MB to 32.4 MB. Fix still to apply: add a `kiln-no-vscode` plugin to `vite.app.config.js` that answers `./workbench.js` (imported only by `start.js`) with a stub module that throws. Tested with the repo as root: 17.5 MB, the difference from before the branch is 2 KB. The working copy is in `C:\Users\Sailesh\AppData\Local\Temp\kiln-agents\config\vite.app.nowb.config.js`.

**Dev server.** `vite.config.js` `optimizeDeps.exclude` lists `@codingame/monaco-vscode-api` and `@codingame/monaco-vscode-editor-api`, which is correct for those two. Without the next two packages, dev logs "does not exist ... in the optimize deps directory" for the theme file icons (`new URL('./resources/...svg', import.meta.url)` in `theme-defaults`) and the webview service worker returns 404 (`view-common`). Add both to `optimizeDeps.exclude`:
`@codingame/monaco-vscode-view-common-service-override`, `@codingame/monaco-vscode-theme-defaults-default-extension`.
With only these two added, 2,660 modules reachable from `src/main.js` and `src/vscode/workbench.js` answer with no errors and no warnings. Two more packages, `extensions-service-override` and `extension-gallery-service-override`, also reference `./vscode/src/...` assets from prebundled code. They were excluded in a test run too, and that run was clean as well, but no log flagged them, so whether they are needed is not proven. The production build does not need any of this: its SVG icons are inlined and the webview files are emitted.

**Message on a hosted page.** Outside the desktop app the Extensions view shows `Extensions work in the Kiln desktop app, with "This computer" selected.` (`src/vscode/start.js:14-17`; the server gives the same text for a 501 on the route). Its style, `#view-ext .ext-off`, lives in `src/vscode/workbench.css:11`, which only the VS Code module loads, so on hosted pages the text is unstyled (`src/main.js:660`). Fix: move that rule into `src/main.js`'s stylesheet or the shell CSS.

**Not checked.** No run inside the desktop app, no run of the Extensions view, no install or uninstall of an extension, no test suite. The desktop test for the installer's file list was not run either, so the engine gap above is from reading the config only.

**Where data lives (desktop, Windows).** `%APPDATA%\Kiln\extensions\` (extensions, `data`, `mirrors`, the connection `token`), and project folders in `%USERPROFILE%\Kiln Projects\`. `docs/DESKTOP.md` "Where data lives" does not list either yet.
