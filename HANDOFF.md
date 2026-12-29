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
- **Features added in this edition** (2026-12-29, branch `kiln-more`). All three work only in the desktop app on This computer, for a folder opened there.
  - **Review Changes** (Source Control, top section; `src/review`, `server/modules/folder/review.js`). Files another program changed (Claude Code in a terminal, for example) are listed with a side-by-side diff, and Accept or Reject for each change block and for the whole file. Compare with: changes made outside Kiln (default), a checkpoint (New checkpoint button, or `checkpoint` in Kiln's terminal; in a Git repo it is `git stash create` plus copies of untracked files, which changes nothing in the repo), or the last commit. Reject edits the document like typing, checked against the text at that moment, so the person's own edits stay. On Linux the folder watcher now watches each folder itself, because Node's recursive watch stopped seeing a file once a program replaced it with a rename.
  - **Notebooks** (`src/notebook`, `server/modules/notebook`). A `.ipynb` opens as cells: run (Ctrl+Enter, Shift+Enter), Run All, Interrupt, Restart, outputs (text, errors, pictures), saved back as nbformat 4 as Jupyter writes it. The kernel is ipykernel through jupyter_client (`kernel_bridge.py`), started under `unshare --net` with Unix sockets, so cell code has no network. Python is the folder's `.venv` or `venv`, else `python3`. Without ipykernel the notebook says: `sudo pacman -S python-ipykernel`. A notebook with outputs over 1 MB cannot be saved (Kiln's file limit); the notebook says so.
  - **Run and Debug** (`src/debug`, `server/modules/debug`). F5 debugs a `.py` (debugpy, Debug Adapter Protocol over stdio; without it: `sudo pacman -S python-debugpy`) or `.js/.mjs/.cjs` file (Node.js inspector). Other files run as before; Run Without Debugging is Ctrl+F5. Breakpoints (gutter, F9), Variables, Call Stack, Breakpoints list, toolbar and VS Code keys F5, F6, F10, F11, Shift+F11, Shift+F5, Ctrl+Shift+F5, Ctrl+Shift+D, and a Debug Console that evaluates in the paused frame. A program that reads typed input should use Ctrl+F5.
  - **Checked only with stand-ins:** the real ipykernel and debugpy were not installed where this was built; the tests use stand-ins (`server/modules/notebook/test`, `server/modules/debug/test`). The Node.js debugger and the network block were tested for real. The page itself was built and its logic tested, but not looked at in a browser.

Keyboard shortcuts are declared in [src/shell/vscode-keymap.js](src/shell/vscode-keymap.js) (VS Code's Windows defaults). `node --test src/shell/vscode-keymap.test.js` fails if a registered command's keys differ from that table, and prints the VS Code shortcuts Kiln does not implement yet. `node --test src/shell/menus-audit.test.js` checks the menu bar (top-level menus, registered commands, separators). `npm run test:desktop` checks that the installer excludes tests, data, databases and screenshots.

Known gaps: New Untitled File is Ctrl+Alt+N (VS Code: Ctrl+N); the command registry supports single key chords only, so VS Code chords such as Ctrl+K Ctrl+S do not work; the Edit shortcuts (undo, copy, find and so on) are handled by Monaco, not by the registry; the list of unimplemented shortcuts is printed by the keymap test.
