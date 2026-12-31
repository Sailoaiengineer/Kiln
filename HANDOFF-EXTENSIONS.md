# Handoff: extension store in Kiln (2026-12-31)

Branch `extensions`, on this laptop only. Nothing is pushed, no installer is built, and the installed Kiln in `C:\Program Files\Kiln` is unchanged. Not ready to use yet.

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

## Test results

| Suite | Result |
| --- | --- |
| App | 258 pass |
| Desktop | 255 pass, 2 skipped, 1 fails as before (Playwright is not installed) |
| Folder sync and engine | 18 pass, including the real engine |
| Whole server suite | 542 pass, 21 fail, the same 21 as before this work. Last run before the latest sync and engine fixes: run it again |

## To do, in order

1. **Kiln quits during the store step of the test.** It exits with code 0 a few seconds after Ctrl+Shift+X, in two runs. Cause unknown. The test opens a visible window, so someone may simply have closed it. Run it again and leave the window alone.
2. Extension icons in the left bar do not draw. The engine's address needs an `Access-Control-Allow-Origin` header for Kiln's page (add it in the desktop session), and `railHtml` in `src/main.js` encodes the address twice.
3. Hide VS Code's logo in the empty editor (`.letterpress`). It sits behind the Kiln flame.
4. Finish the real-app test: open a file, type, Install button, extension panels, sign-in links, saved logins after a restart, project switch, rename of an open file, sign out and in. These are written but have not been seen working.
5. Package the engine. `docs/extensions-wip/fetch-engine.mjs` downloads it and checks its checksum; move it to `desktop/scripts/`. Add to `extraResources` in `desktop/package.json`:
   `{ "from": "engine", "to": "engine", "filter": ["**/*", "!**/*.test.js", "!**/test/**"] }`
   Add `desktop/engine/` to `.gitignore`. Without this an installed Kiln says "The extension engine is missing".
6. Ask the user before testing Claude Code (175 MB) and Codex (460 MB) inside Kiln. Codex is the bigger risk: it uses VS Code features that are normally off. Kiln now passes on the engine's permission for them, untested.
7. Update README, HANDOFF and NOTICE. Drafts are in `docs/extensions-wip/`; the NOTICE text still has to be written (VSCodium, VS Code, Node.js and the `@codingame` packages are MIT). Then delete that folder.
8. Build with `npm run dist:win` in `desktop`. Windows may block a build tool while Developer Mode is off. The installer will probably be unsigned, so expect a SmartScreen warning. It may default to a different folder from `C:\Program Files\Kiln` and leave two copies.
9. Push the `extensions` branch.

## Known limits

- An extension can read the user's files and keys and run programs. VS Code's folder trust question is left on for that reason.
- Pylance is not on Open VSX. BasedPyright is the replacement for Python.
- Go and Rust get slightly older extension versions, because the newest need a later VS Code.
- `.env`, `.npmrc`, key files, `node_modules` and most dot-folders stay on disk only, so they do not show in Kiln's Explorer.
- Kiln's own colours do not follow an installed theme; only the editor's do.
- Not tested: files locked by another program, and whether programs started by an extension stop if Kiln crashes.

## Running it for development

The engine and test files are in `%TEMP%\kiln-spike`, `%TEMP%\kiln-e2e` and `%TEMP%\kiln-agents`. Windows may clear them. The engine can be fetched again with the script above.

```powershell
cd C:\Users\Sailesh\Kiln-release
npm run build
$env:KILN_ENGINE_DIR = "$env:TEMP\kiln-spike\reh"
npm run desktop
```

This uses the real Kiln profile and creates `Kiln Projects` in the home folder. For a throwaway profile, use the test driver `docs/extensions-wip/drive.mjs`. It expects its test extension in `%TEMP%\kiln-e2e\fixture`; a copy is in `docs/extensions-wip/test-extension`.
