# Handoff: extension store in Kiln (2026-12-31)

Branch `extensions`, pushed to GitHub (saileshrajaram1-cmyk/Kiln-1, moved from Sailoaiengineer/Kiln on 2027-01-01), not merged into `main`. No installer is built yet, and the installed Kiln in `C:\Program Files\Kiln` is unchanged. Not ready to use yet.

## What was asked for

- An app-store style Extensions screen in the Kiln desktop app: real VS Code extensions from Open VSX, icon in the left bar, Ctrl+Shift+X.
- Nothing pre-installed. **Do not download any extension, even for a test, without asking the user first.**
- AI extensions (Claude Code, Codex) and programming language support matter most.
- Extensions are for this user only, not for project members.
- At the end: a Windows installer, a terminal command that restarts Kiln, and the `extensions` branch pushed to GitHub. The user agreed to pushing that branch, not to merging into `main`.

## How it works

- `src/vscode/start.js` picks the editor. Desktop app with "This computer": VS Code's own editor (`src/vscode/workbench.js`). Browser or remote server: Kiln's old editor (`src/editor.js`), so live cursors are unchanged there, and extensions do not work there.
- `server/modules/exthost/index.js` starts the extension engine (VSCodium's extension server) on 127.0.0.1 behind a random token.
- `server/modules/exthost/mirror.js` keeps each project and a real folder in step, both ways. Folder: `%USERPROFILE%\Kiln Projects\<name>-<id>`. If both sides changed, Kiln's text wins and the other goes to Version History.
- `desktop/secrets.js` stores extension logins, encrypted by Windows. `kiln://publisher.name/...` links go back to the extension that asked for a sign-in.
- **The versions must match exactly:** `@codingame/monaco-vscode-*` 33.0.9 and VSCodium engine 1.121.03429 are both built from VS Code 1.121.0. Never update one alone.

## Seen working

- The store lists and searches real extensions (in a separate test page).
- Claude Code installed, started and showed its sign-in screen (in the same test page, not in Kiln itself). It was deleted afterwards. Nobody has signed in or sent it a message.
- In the real Kiln app, with a throwaway profile and a tiny extension written for the test: the new editor starts, the extension runs, its icon appears in the left bar, its status bar text shows, and a file it wrote appeared in Kiln's Explorer.

## Cloud session, 2027-01-01

Done in a cloud session on Linux from the pushed `extensions` branch. It could not run the Windows app, so nothing below has been seen on screen yet.

- **Icons in the left bar (old step 2).** `railHtml` in `src/main.js` ran `encodeURI(decodeURI(url))`, which turned `%2F` into `%252F`, so the engine got a broken path. It now uses `cssUrl()` from the new `src/vscode/icon-url.js`, which encodes nothing again. `iconOf` in `src/vscode/workbench.js` uses `toString()`, so both kinds of address arrive encoded once. For the CORS header: `server/modules/exthost/index.js` now offers `ctx.services.exthost.authority()`, `desktop/server-host.js` returns `engineOrigin()`, and `hardenSession` in `desktop/security.js` adds `Access-Control-Allow-Origin: <Kiln's page origin>` (never `*`) only to answers from the engine's exact `http://127.0.0.1:<port>`, through `session.webRequest.onHeadersReceived({ urls: ['http://127.0.0.1/*'] })`. The header logic is the pure function `engineCorsHeaders`, with tests. If icons still do not draw, first check that this filter matches the engine's port in Electron.
- **VS Code logo (old step 3).** `src/vscode/workbench.css` hides `.monaco-workbench .editor-group-watermark .letterpress`. VS Code's shortcut list in the empty editor stays.
- **Engine packaging (old step 5).** `desktop/scripts/fetch-engine.mjs` (moved), `npm run fetch-engine` in `desktop`, and `dist:win` now runs it first, because electron-builder only warns when the folder is missing. The engine entry is in `build.win.extraResources` (it is a Windows-only build), which electron-builder adds to the top-level list. `desktop/engine/` is in `.gitignore`. The packaged path matches `desktop/main.js` (`resources\engine`). Its test is `desktop/test/fetch-engine.test.js`; the unpack tests run only with `KILN_ENGINE_TARBALL` set.
- **Docs and NOTICE (old step 7).** README (corrections and an Extensions section), HANDOFF.md (Extensions section) and NOTICE (Code - OSS 1.121.0, `@codingame/monaco-vscode-*` 33.0.9, VSCodium extension server 1.121.03429, Node.js, all MIT; the `@codingame` dependencies' own licences are named) are updated. `docs/extensions-shortlist.md` lists AI and language extensions checked against VS Code 1.121.0. `docs/extensions-wip/` is gone: the test driver and test extension moved to `desktop/test-e2e/`, the drafts were folded in.
- **Restart command.** `desktop/scripts/restart-kiln.ps1`, run with `cd desktop; npm run restart:kiln`. It stops only processes whose exe is inside the installed Kiln folder, so a dev copy is left alone. Options after `--`: `-NoStart`, `-Path <folder>`, `-All`, `-TimeoutSeconds <n>`. It has never been parsed or run by PowerShell.
- **Kiln quitting after Ctrl+Shift+X (old step 1), read from the code, not reproduced.** Nothing Ctrl+Shift+X starts calls `app.quit`, `window.close` or `process.exit`: it only switches Kiln's side view (`src/main.js` `workbench.view.extensions`), the engine is already running by then, VS Code's `hostService.close()` is never called by the parts Kiln loads, and a crashed page or engine does not quit Electron. Exit code 0 means an orderly quit, i.e. the window was closed. The likeliest closer was the test driver itself: `js()` and `shot()` in `desktop/test-e2e/drive.mjs` read `r.result` of a DevTools error answer (page reloading, page crashed, screenshot refused), threw, and the `catch` went straight to `Browser.close`, which quits Kiln with code 0. Fixed: error answers are now values (`CDP ERROR ...`), calls on a closed connection return at once instead of hanging, and the driver prints `PAGE CRASHED`, `PAGE LOADED`, `DEVTOOLS DETACHED`, times, `closing Kiln: <why>` and `APP EXIT ... (ON ITS OWN ...)` or `(after the driver closed it ...)`. What caused the DevTools error (if that was it) is still unknown, so Kiln now logs `[kiln] quit: <reason>` before each quit it asks for, and `diag:` lines (new `desktop/diagnostics.js`, listen-only) for window close, not responding, full page loads, renderer or helper process gone, will-quit and the exit code. The engine logs `extension engine exited by itself (code, signal)` if it ends without Kiln stopping it. `diagnostics.js` is added to `build.files`, with a test that every local module `main.js` imports is listed there.
- **CORS filter port.** Chromium match patterns take any port when none is written, so `http://127.0.0.1/*` should already match the engine's port (checked from Chromium's match-pattern rules, not in a running Electron: the Electron binary is not installed here). To be sure, the filter is now `['http://127.0.0.1/*', 'http://127.0.0.1:*/*']`; if Electron refused the pair it falls back to the first one alone, and the permission handlers are still set.
- **Not checked:** NOTICE copyright lines for VSCodium and CodinGame, the engine's own licence files and Node.js version, whether the `!**/test/**` filter drops anything the engine needs, and the Open VSX versions in the shortlist.

- **Engine missing its node_modules in the installer (found 2027-01-01 after the first laptop install).** The installed Kiln said "Extensions could not start: the engine stopped". electron-builder's copy filter always drops a `node_modules` folder at the top of an `extraResources` source, whatever the filter says (`app-builder-lib/out/util/filter.js`), so `resources\engine\node_modules` was missing and the engine could not load. `build.win.extraResources` now has a second entry, `engine/node_modules` to `engine/node_modules`, and `desktop/test/packaging.test.js` checks it. Checked by running electron-builder's own copy code on a small folder; not yet in a real installer.

## Test results

Linux, 2027-01-01, after the changes above.

| Suite | Result |
| --- | --- |
| App (`npm test`) | 262 pass, 0 fail (258 before, 4 new) |
| Desktop (`npm test` in `desktop`) | 269 pass, 0 fail, 3 skipped (265 before the quit diagnostics): the real-app test (no screen here) and two engine unpack tests (no tarball) |
| Folder sync and engine (`server/modules/exthost`) | 17 pass, 2 skipped (16 before the engine exit log): the real-engine test (no engine here) and one rename test that only runs on Windows |
| Whole server suite | 592 pass, 0 fail, 4 skipped (591 before the engine exit log). On Windows on 2026-12-31 it was 542 pass and 21 fail. The same suite on Linux before these changes was also 591 pass, 0 fail, so those 21 only fail on Windows. |

## To do on the laptop, in order

1. Point the laptop at the moved repo: `git remote set-url origin https://github.com/saileshrajaram1-cmyk/Kiln-1.git`, then `git pull` on `extensions` (or apply the patch file, if it was not pushed).
2. `npm ci` in the repo, then `cd desktop; npm ci; npm run fetch-engine`.
3. `cd ..; npm run build`, then `cd desktop; npm test` and `cd ..\server; npm test`. Compare with the table above. The 21 Windows server failures from before should still be the only ones.
4. Real-app test, from the repo folder: `node desktop\test-e2e\drive.mjs $env:TEMP\kiln-e2e ext` (it uses `desktop\engine` unless `KILN_ENGINE_DIR` is set). Leave the window alone. Check whether Kiln still quits a few seconds after Ctrl+Shift+X (old step 1; see the note above: if it does, the output now says whether the driver closed it and the `[kiln] quit:` and `diag:` lines say why), that extension icons draw in the left bar, that the VS Code logo is gone behind the flame, and then the rest of the old step 4 list: open a file, type, Install button, extension panels, sign-in links, saved logins after a restart, project switch, rename of an open file, sign out and in.
5. Test Claude Code and Codex inside Kiln (the user agreed; delete both afterwards). Codex uses VS Code features that are normally off, and Kiln passes on the engine's permission for them, untested.
6. Try the restart command once: `cd desktop; npm run restart:kiln`.
7. Build: `cd desktop; npm run dist:win`. If Windows blocks a build tool because Developer Mode is off, stop there. The installer is unsigned (SmartScreen warning is expected) and may install to a different folder from `C:\Program Files\Kiln`, leaving two copies; the user said that is OK.
8. Commit anything the tests changed and push `extensions`. Do not merge into `main`.

## Known limits

- An extension can read the user's files and keys and run programs. VS Code's folder trust question is left on for that reason.
- Pylance is not on Open VSX. BasedPyright is the replacement for Python.
- Go and Rust get slightly older extension versions, because the newest need a later VS Code.
- `.env`, `.npmrc`, key files, `node_modules` and most dot-folders stay on disk only, so they do not show in Kiln's Explorer.
- Kiln's own colours do not follow an installed theme; only the editor's do.
- Not tested: files locked by another program, and whether programs started by an extension stop if Kiln crashes.

## Running it for development

The engine and test files are in `%TEMP%\kiln-spike`, `%TEMP%\kiln-e2e` and `%TEMP%\kiln-agents`. Windows may clear them. The engine can be fetched again with `npm run fetch-engine` in `desktop` (into `desktop\engine`).

```powershell
cd C:\Users\Sailesh\Kiln-release
npm run build
$env:KILN_ENGINE_DIR = "$PWD\desktop\engine"   # optional: this is the default
npm run desktop
```

This uses the real Kiln profile and creates `Kiln Projects` in the home folder. For a throwaway profile, use the test driver `desktop/test-e2e/drive.mjs`. It uses `<work folder>\fixture` as its test extension if that exists, and otherwise copies in `desktop/test-e2e/test-extension`.

## Faster folder sync (branch mirror-incremental)

Branched from `extensions` at 1af35ef. Not pushed. The project <-> folder mirror (`server/modules/exthost/mirror.js`) used to read, stringify and hash every file on both sides on every pass, and a pass ran after every keystroke-save (the workbench autosaves every 300 ms). It now looks only at the paths that changed.

What changed:
- The folder watcher's file names (backslashes turned into `/`) and a new doc-side notice name the dirty paths. `sync` gained two services, `fileView(projectId)` (paths, texts read only when asked for) and `onFilesChanged(projectId, fn)` (paths whose text, existence or name changed; `null` when unknown). They are built on `watchProjectFiles` in `server/lib/project-files.js`. Nothing else in `sync` changed.
- Caches: disk `{size, mtimeMs, inode, hash}` per path, and the doc text's hash per path (dropped by every notice for that path). A file changed in the last 2 s is always read again, because a second write can keep the same mtime.
- A full pass still runs at start, on a watcher event with no file name (overflow), a watcher error, a notice with no paths (doc reloaded), a deleted root folder, whenever a synced file is gone from disk (so the emptied/swapped folder check and the two-pass delete work as before), and when two names differ only by case.
- Safety net: every 60 s the folder is walked and stat-ed (no reads). A file whose stat the cache has not seen is passed incrementally; a file gone means a full pass. It does not load the project doc unless something changed, so idle docs still unload.
- The state file is written only when its text changed.
- The merge rules are the same: three-way by hash, Kiln wins a conflict and the disk text goes to Version History, an edit beats a delete, a disk delete needs two passes, private and unstorable files as before. `flush()` is still a full pass; a sync without `onFilesChanged` (test fakes) works as before.

Measured in the cloud session (Linux, Node 22, real mirror.js, a real Y.Doc and the real fs.watch, 2,000 files x 8 KB; the benchmark script is not in the repo). "Busy" is main-thread time (event loop utilisation):

| | before | after |
|---|---|---|
| typing: 20 one-letter edits, 300 ms apart (main thread busy) | 4,089 ms of 7.5 s | 187 ms |
| one disk edit: in the project after | 433 ms (674 ms busy) | 159 ms (16 ms busy, mostly the 150 ms debounce) |
| 2,000 disk edits: all in the project after | 1,695 ms (1,380 ms busy) | 1,088 ms (821 ms busy) |
| full pass, nothing changed | ~380 ms | ~90 ms |
| whole-project reads (getProjectFiles) during typing | 19 | 0 |

Risks:
- A missed watcher event for a file whose size and mtime did not change is not seen (same limit as git). The 2 s rule covers the usual case of two quick saves.
- The doc side trusts the change notices. A doc changed with no notice (only possible while it is not loaded) is covered by the `null` notice sent on every load.
- The periodic scan costs one walk and a stat per file each minute (about 30-60 ms for 2,000 files).

To check on Windows:
- `fs.watch` recursive gives `src\a.txt`: edit a file in VS Code's view and in Notepad, and check it shows in Kiln within a second; type in Kiln and check the disk file follows.
- Rename a folder in Explorer, delete a folder, and rename `readme.md` to `README.md`: each should end as before (the case rename runs a full pass).
- `git checkout` of another branch in the project folder (many events at once): should settle to the same files on both sides.
- Leave Kiln idle for a few minutes with the folder open and check Task Manager shows no steady CPU use.

## In-app updates (branch in-app-updates)

Branch `in-app-updates`, made from `extensions` at 1af35ef, in a cloud session on Linux on 2027-01-01. Pushed to Kiln-1, not merged into `main`; combined with the other branches in `all-features`. Nothing here has run on Windows yet.

### What it does

- **Help > Check for Updates…** (also a button in the About box, and in the Kiln menu on a Mac). Kiln asks GitHub for the latest release of `saileshrajaram1-cmyk/Kiln-1`, reads its `latest.yml`, and if that version is newer than the running one shows "Kiln X is available (you have Y). Download and install now?". On **Download and install** it downloads the installer (progress in the taskbar button), checks its size and sha512 against `latest.yml`, and refuses to run it if either differs. Then it asks **Install and restart** / **Later**. Install and restart starts the installer with `/S --updated --force-run` and quits Kiln; the installer updates in place and opens Kiln again.
- **Quiet check at start:** at most once a day, 15 seconds after the window opens, only in the installed app. It only offers (Download and install / Later / Skip this version / Release notes) and never installs by itself. Errors stay in the log (`[kiln] update check failed: ...`). Turn it off with **Help > Check for Updates at Start** (saved in `settings.json` as `updates.autoCheck`; `updates.lastCheck` and `updates.skipVersion` are stored there too). `KILN_NO_UPDATE_CHECK=1` also turns it off for one run.
- **Other platforms and dev copies** (`npm run desktop`): Kiln says it cannot update itself there and offers the release page.
- **Safety:** requests go only to `https://api.github.com` (the release lookup) and `https://github.com`, `https://objects.githubusercontent.com`, `https://release-assets.githubusercontent.com` (downloads). Redirects are followed by hand, up to 5, and each must stay on those hosts. No login or token is sent. Drafts and pre-releases are never offered. The installer file name must be plain (`Kiln-Setup-1.2.3.exe`), and the GitHub asset's size must match `latest.yml` too. Downloads go to `%TEMP%\kiln-update` (older files there are deleted first; a matching file already there is reused).
- **Code:** `desktop/updater.js` (no new dependencies; electron-updater is not used). Pure, tested parts: `compareVersions`/`isNewer` (semver incl. pre-release order), `parseLatestYml`, `selectInstaller`, `planFromRelease`, `isAllowedUrl`, `sha512Matches`, `repoFromPackage`, `shouldAutoCheck`. `createUpdater()` holds the dialogs, with Electron passed in so tests fake it. Menu items in `desktop/menu.js`, wiring in `desktop/main.js`, `updates` settings in `desktop/settings.js`.
- **Which repo:** `build.publish` in `desktop/package.json` (`provider: github, owner: saileshrajaram1-cmyk, repo: Kiln-1`). The same entry makes electron-builder write `latest.yml` and `resources\app-update.yml` inside the installed app. The installed app reads the repo from `app-update.yml`, because electron-builder deletes `build` from the `package.json` it packs (found 2027-01-01; before, the installed app always used `FALLBACK_REPO`, which only worked because it is the same repo). A dev copy reads `package.json`. `FALLBACK_REPO` in `updater.js` is used when neither names a GitHub repo; a test checks that it matches `build.publish`, so change both together.

### Build changes

- Every `dist*` script now passes `--publish never`, so electron-builder writes `latest.yml` but never tries to upload (and needs no GitHub token).
- `nsis.artifactName` is `${productName}-Setup-${version}.${ext}`, so the installer is `desktop\dist\Kiln-Setup-X.Y.Z.exe` with no spaces. That name is the same in `latest.yml` and on GitHub (GitHub would otherwise rename spaces, and `latest.yml` would name a file that does not exist).
- `updater.js` is in `build.files` (the packaging test checks every module `main.js` imports).

### How to publish an update so Kiln finds it

1. Raise `"version"` in `desktop/package.json` (for example `0.4.0` to `0.4.1`; it must be plain `X.Y.Z` to be offered). Commit.
2. `cd desktop; npm run dist:win`. Check `desktop\dist\` for `Kiln-Setup-X.Y.Z.exe` and `latest.yml` (and `Kiln-Setup-X.Y.Z.exe.blockmap`, which is optional).
3. On GitHub, Kiln-1 > Releases > Draft a new release: tag `vX.Y.Z` on the commit you built, upload **both** `Kiln-Setup-X.Y.Z.exe` and `latest.yml` (do not rename either, do not edit `latest.yml`), leave **"Set as a pre-release" unticked**, and publish (a draft is invisible to the API). The newest published non-pre-release is what Kiln sees as "latest".
4. An installed Kiln from before this branch has no updater: install this branch's build once by hand. From then on, Help > Check for Updates… or `npm run update:kiln` does it.

The installer is not signed, so SmartScreen (or the browser) may warn on each update. Kiln in `C:\Program Files\Kiln` (installed for all users) makes the installer ask for administrator rights each time (UAC); if that prompt is refused, the update does not happen and Kiln stays closed until started again.

### Terminal command

`cd desktop; npm run update:kiln` runs `desktop/scripts/update-kiln.ps1`: finds the installed Kiln and its version (registry `DisplayVersion`, else the exe's version), reads the latest release's `latest.yml`, compares, downloads the installer to `%TEMP%\kiln-update`, checks size and sha512, stops Kiln with `restart-kiln.ps1 -NoStart`, runs the installer with `/S --updated` and waits, then starts Kiln. Options after `--`: `-Check` (only report), `-Force` (install even if not newer), `-Path <folder or Kiln.exe>`, `-Repo owner/name`. Exit codes are listed in the script's help (`Get-Help .\scripts\update-kiln.ps1 -Full`). `Kiln.exe --update` was not added.

### Tests

Desktop `npm test`: 292 pass, 0 fail, 3 skipped (269 before; 20 in the new `test/updater.test.js`, 3 new menu tests, 1 new settings test, and the settings defaults test updated). App `npm test`: 262 pass, unchanged.

### Not checked yet

- Nothing was run in Electron (no Electron binary in the cloud session) or on Windows: the menu items, dialogs, taskbar progress, the quiet start check, and the real download from GitHub (no release exists yet to download).
- The silent update itself: that `/S --updated --force-run` updates a Kiln installed with the assisted (`oneClick: false`) installer in place, asks for UAC for a per-machine install, and starts Kiln afterwards. This was read from electron-builder 26's NSIS templates (`installer.nsi` elevates a silent per-machine upgrade; `--force-run` starts the app after a silent install), not tried. Also unknown: whether the extension engine's `node.exe` is always gone before the installer replaces files (Kiln stops it when quitting).
- The EACCES fallback (start the installer through PowerShell `Start-Process -Verb RunAs`) is tested only with a fake.
- `update-kiln.ps1` has never been parsed or run: PowerShell is not available in the cloud session. Try `npm run update:kiln -- -Check` first.
- That `npm run dist:win` really writes `latest.yml` with `--publish never` and names the file `Kiln-Setup-X.Y.Z.exe` (read from electron-builder's code, and the config passes its schema check, but no build was run).

## Bug hunt on the merged kiln-release (branch dbg-desktop, 2027-01-01)

Cloud session on Linux, desktop/, server/ and packaging only. Nothing here was run on Windows.

- **Quit could undo an extension's last save.** The server closed `sync` before the extension mirror, so the mirror's last pass at quit wrote into a project that was never stored, while the mirror's state file recorded the new disk text. At the next start the disk matched that state and the old project text was written back over the file. `server/modules/index.js` now has `closeFirst` (exthost, debug, notebook, folder), which `server/app.js` closes before the rest. Test: `server/modules/exthost/engine.test.js`, last test.
- **A file at a drive root (`kiln C:\notes.txt`) could never load or save.** `locate` in `server/modules/folder/files.js` checked `root + sep`, which is `C:\\` for a drive root. Test: `server/modules/folder/files.test.js`.
- **Run and Debug on Windows.** Python was looked for in `.venv/bin/python` and then `python3` (on Windows: `.venv\Scripts\python.exe`, then `python`; `python3` is usually the Microsoft Store placeholder). The process-group kill did nothing on Windows (`process.kill(-pid)` has no process groups there), so a JavaScript program kept running after Stop (it only lost its debugger), and a Python adapter that did not exit on its own stayed; it now uses `taskkill /T /F`. Debugged programs no longer open a console window (`windowsHide`, not detached on Windows). Test: `server/modules/notebook/python.test.js` (the Windows kill and window are not tested here).
- **Notebooks on Windows** now say that cells run only on Linux for now (the network is turned off with `unshare`), instead of asking for util-linux.
- **Updater repo** in the installed app: see "Which repo" above.
- Not changed: when a project is a linked real folder, the VS Code editor still works on its mirror copy in `Kiln Projects`, not on the real folder. The two do not write the same folder (the project document sits between them), so they do not fight, but extensions, VS Code's terminal and language servers there see no `.git`, `node_modules`, `.env` or files Kiln does not load. Pointing the editor at the real folder would make every keystroke saved by VS Code show in Review Changes as a change from outside, so it needs its own design.
