# Kiln handoff (updated 2026-12-24, icons)

**Kiln Code (VSCodium-based, installed at %LOCALAPPDATA%\Programs\Kiln Code):** its leftover VSCodium logos (exe/taskbar icon, empty-editor watermark, code-icon.svg, code.ico) are replaced by `kiln-code/Apply-Kiln-Logos.ps1` in the project files; re-run it after Kiln Code updates.

**Latest change (2026-12-24):** every place that could show a non-Kiln logo now shows the flame: browser-tab favicon (`public/favicon.svg`), window and taskbar icon (`icon:` on both windows, AppUserModelId `dev.kiln.app`), the About box, and the Desktop/Start shortcuts (installer sets `IconLocation` to `resources\icon.ico`). `icon.png` and `icon.ico` ship in the app's resources. The `Kiln.exe` icon itself was already the flame. Code: `kiln-plain.bundle`, branch `icons` (on top of `plain`). Tests: client 258, desktop 253 pass. Windows build `Kiln-0.4.0-win.zip` (SHA-256 3432ab88...5848) is split into 7 parts with `Install-Kiln.cmd`.

# Handoff

Notes for whoever takes over the code next. Start with [README.md](README.md).

## Plain VS Code edition

Kiln's editor is meant to look and behave exactly like VS Code (Dark Modern theme, same menus, labels, shortcuts and dialogs). The only differences are Kiln's own features.

- **Removed:** the team chat and channels, the Kiln AI panel, the Run and Preview buttons on the run bar, the 3D modeler entry points, and the built-in extensions (Blender excepted).
- **Kiln adds, only inside a created project:** project members with live cursors and project chat, and shared AI (each member connects their own API key and grants teammates a monthly cap). The automatic Personal workspace has none of these.
- **Brand:** a flame watermark in the empty editor.
- **Features added in this edition:** _to be filled in by the integrator._

Keyboard shortcuts are declared in [src/shell/vscode-keymap.js](src/shell/vscode-keymap.js) (VS Code's Windows defaults). `node --test src/shell/vscode-keymap.test.js` fails if a registered command's keys differ from that table, and prints the VS Code shortcuts Kiln does not implement yet. `node --test src/shell/menus-audit.test.js` checks the menu bar (top-level menus, registered commands, separators). `npm run test:desktop` checks that the installer excludes tests, data, databases and screenshots.

Known gaps: in a browser tab, New Untitled File stays Ctrl+Alt+N because Ctrl+N opens a new window (the desktop app uses Ctrl+N, and both sequences work when the event reaches the page). Browsers also reserve Ctrl+O and Ctrl+Shift+T, so those keys work in the desktop app and from the menus; the same commands are bound for when the event reaches the page. The Edit shortcuts (undo, copy, find and so on) are handled by Monaco, not by the registry. Multi-chord sequences such as Ctrl+K Ctrl+S are supported.
