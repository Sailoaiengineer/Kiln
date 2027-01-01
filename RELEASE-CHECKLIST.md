# Release checklist: Kiln 0.6.2 (branch `kiln-release`)

`kiln-release` combines `all-features` (VS Code extensions, faster folder sync, in-app updates) with the Dec 27 to 30 work from `kiln-apitester` (New Text File's language list, Review Changes, notebooks, Run and Debug, Git section, API tester, pictures and SVGs, chat, 3D modeler, Kiln's own extensions), plus two debug passes. Nothing here is merged into `main`, tagged or published.

## Why 0.6.x

GitHub already has two `v0.5.0` releases on Kiln-1 from the older `claude/in-app-updates` line (Dec 29): a published one that only holds a `.blockmap`, and a draft with a full installer. This release (0.6.2; 0.6.0 and 0.6.1 were only built on the laptop, never published) must be newer than both, or the updater could offer that older line. Before publishing 0.6.2, either delete both `v0.5.0` releases or leave the draft unpublished. The published `v0.5.0` has no `latest.yml`, so until 0.6.2 is out, Check for Updates says there is no usable update.

## Tests (Linux, cloud, 2027-01-01)

| Suite | Result |
| --- | --- |
| App (`npm test`) | 516 pass, 0 fail |
| Desktop (`npm test` in `desktop`) | 332 pass, 4 skipped (no screen, no engine tarball), 0 fail |
| Server (`npm test` in `server`) | 717 pass, 5 skipped, 0 fail |
| Web build (`npm run build`) | builds |

Not run on Windows yet. On Dec 31, 21 server tests failed on Windows and pass on Linux; they were not looked at.

## 1. Build on the laptop

```powershell
cd C:\Users\Sailesh\Kiln-release
git fetch origin
git checkout -B kiln-release origin/kiln-release
npm install
cd desktop
npm install
npm run dist:win
```

Check that `desktop\dist` has `Kiln-Setup-0.6.2.exe` and `latest.yml`, and that `desktop\dist\win-unpacked\resources` has `engine\node_modules`, `server\node_modules`, `dist`, `icon.ico` and `app-update.yml`.

## 2. Install and click through (Windows, This computer)

New in 0.6.1 and 0.6.2, check these first:

- Claude Code's panel draws (it was a blank black screen in 0.6.0), and its icon shows in the left bar right after installing, without opening Extensions.
- Code is coloured in `.py`, `.js` and other files (0.6.0 showed one flat colour).
- An empty Untitled file shows "Select a language"; the list has every language; a pick colours the file and the hint goes away.
- Closing Kiln with unsaved work asks "Close anyway" or "Stay".
- "Open with Kiln" on a file in another folder opens that file.
- An invite link made for one email now only works for an account with that email, verified.
- The 3D modeler opens, closes and reopens; if it can't start, it says so and tries again next time.
- If something fails, Kiln now writes a log to `%APPDATA%\Kiln\logs\main.log`.


1. Run `Kiln-Setup-0.6.2.exe`. Kiln starts with no "The editor could not start" message, and files open from the Explorer.
2. **New Text File** (File menu, welcome page, Ctrl+Alt+N, and Ctrl+N inside the editor): the language list opens over a new Untitled file; picking Python colours it; Ctrl+S offers `main.py`.
3. Close an empty Untitled tab: no Untitled file is left behind.
4. Open a `.png`, an `.svg` and an `.ipynb`: each shows; clicking a text file brings the editor back; Ctrl+W closes the picture. (Notebook cells run on Linux only for now.)
5. **Extensions** (Ctrl+Shift+X): the Open VSX store opens at normal text size; install a small extension; its icon shows in the left bar. Claude Code is a big download (about 175 MB); delete test extensions afterwards.
6. Quit Kiln right after an extension saves a file, start again: the file keeps the new text.
7. **Review Changes:** change a file with another program; Accept and Reject work.
8. **Run and Debug:** on a `.py` (with and without a `.venv`) and a `.js`: a gutter click or F9 sets a breakpoint, F5 stops there, no console window opens, Stop ends the program (check Task Manager).
9. **Run a File** runs the file just picked. **API tester** sends a request. **Git section** shows history.
10. Save As on an Untitled file works.
11. `cd desktop; npm run restart:kiln` restarts Kiln; `npm run update:kiln -- -Check` reports the version (both scripts have never run in PowerShell before).

## 3. Publish (only when you decide to)

1. Deal with the two `v0.5.0` releases (see above).
2. On GitHub, create a release on `saileshrajaram1-cmyk/Kiln-1` with tag `v0.6.2` on the `kiln-release` commit you built from, not marked pre-release.
3. Upload `Kiln-Setup-0.6.2.exe` and `latest.yml` from `desktop\dist`, with their names unchanged.
4. The installer is unsigned, so Windows SmartScreen warns on install and on each update.
5. Later updates: raise the version in `package.json`, `server/package.json`, `desktop/package.json` and `server/app.js`, rebuild, and publish a newer release the same way. Installed copies find it with Help > Check for Updates.

## Known limits

- With VS Code's editor (desktop app, This computer), Kiln's own sandboxed extensions are off; they work in the browser and on a shared server.
- For a linked real folder, VS Code's editor, terminal and extensions work on the mirror copy in `Kiln Projects`, so they don't see `.git`, `node_modules` or `.env` there.
- Kotlin, Groovy and Elixir runs fail on Windows (their commands are `.bat` files); older than this release.
- Notebook cells need Linux.
