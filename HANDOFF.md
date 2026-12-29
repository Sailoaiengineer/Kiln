# Handoff (2026-12-28)

Start here, then read [README.md](README.md). Two repos are involved:

| Repo | Branch with the new work | What it holds |
| --- | --- | --- |
| `Sailoaiengineer/Kiln` | `claude/dreamy-pascal-2zmxqm` | the app, and the fast Reel compiler (`reelc/`) |
| `Sailoaiengineer/reel` | `claude/dreamy-pascal-2zmxqm` | the Reel language, its page runtime, and the 3D engine |

Neither branch is merged to `main`, and no pull request is open. Merge the reel branch and the Kiln branch together.

## What changed

**Reel compiler.** Kiln compiles `.reel` pages with `reelc`, written in Rust. This round rewrote its parser, output and expression code for speed.

| Very large test page (1.1 MB) | Before this round | Now |
| --- | --- | --- |
| Command line | 58 ms | 21 ms |
| Inside Kiln (WebAssembly) | 85 ms | 33 ms |
| Original JavaScript compiler | | about 180 to 220 ms |

Normal pages (1 to 2 KB) compile in 0.01 to 0.03 ms on the command line. The goal for the large page was 8 ms on the command line and 15 ms inside Kiln; it was **not** reached. No single slow spot is left, so going further means redesigning how the compiler stores the page in memory. Pages that used to crash the compiler (endless recursion, 100,000-term sums) now give an error or compile.

**3D scenes in Reel.** `<scene>` draws a real three.js scene inside a page: shapes, materials, lamps, floors, particles, and a camera that moves as you scroll. Guide: `docs/scene.md` in the reel repo. Five finished examples are in `examples/scenes/` (perfume, landscape, field, gallery, night) and two starters in `templates/scene-product` and `templates/scene-landscape`.

**Models written in code.** A file named `<name>.model.js` (three.js), `<name>.model.py` or `<name>.model.reel` opens in a 3D viewer when you press Run, and is saved to the project's asset library. File > New 3D Model... makes a starter file. View > Open 3D Modeler opens the older click-to-build modeler, which had lost its menu entry.

**Bringing a model onto a page.** On a Reel page, alone on a line:

```
import from modeler (chair-shop) (chair)
```

The first name is the project, the second is the object. Leave the object out if the project has only one. It works for projects you are a member of, and stops working if you lose access.

**From the round before (v0.5.0, already pushed):** invite links that stay valid until someone leaves or is removed, C and C++ folders with several `main` functions, the Reel language itself, and updates from inside the app.

## Run, build and test

```bash
npm ci                                    # once
npm --prefix server ci                    # once
npm run build                             # build the web app
npm --prefix server start                 # then serve it
npm test                                  # web client
npm --prefix server test                  # server
npm run test:desktop                      # desktop app
```

Installers: pushing a version tag (for example `git tag v0.5.0`, then `git push origin v0.5.0`) builds the Windows installer and the Linux AppImage on GitHub and publishes them. People who installed Kiln then see "Update available" inside the app. See "Publish an update" in [docs/DESKTOP.md](docs/DESKTOP.md). To build the Windows installer on a Windows PC instead: `npm --prefix server ci --omit=dev`, `npm --prefix desktop ci`, then `npm --prefix desktop run dist:win`; it lands in `desktop/dist/`.

In the reel repo: `npm test`.

### After changing Reel

Kiln carries built copies of Reel, so a change in the reel repo reaches Kiln only after these steps (run from Kiln, with the reel checkout at `../reel`):

| You changed | Do this |
| --- | --- |
| `runtime/` or a look | `node server/modules/run/reel/build-runtime.js ../reel` |
| `compiler/compile.js` | make the same change in `reelc/src/`, then run `sh build-wasm.sh` inside `reelc/` |
| tags or attributes | copy `editor/tags.json` to `src/languages/reel-tags.json`, then `node reelc/tools/tables.mjs ../reel` |

Then prove both compilers still agree. The last line must say `"diff":0`:

```bash
cd reelc
cargo build --release --offline
cargo test --release --offline
node tools/diff.mjs ../../reel --edge --fuzz 2000 --expr 1500 --data 300 --seed 1
```

## Where things live

| Part | Files |
| --- | --- |
| Rust compiler | `reelc/src/` (`html.rs` parser, `compile.rs` and `tags.rs` output, `expr.rs` and `eval.rs` expressions) |
| Compiler inside Kiln | `server/modules/run/reel/index.js`, `worker.js`, `reelc.wasm` |
| Models from code | `server/modules/run/models.js` (viewer page), `server/modules/run/kiln3d.py`, `src/run/model.js` |
| `import from modeler` | `server/modules/scene/modeler.js` (finds the model and checks access) |
| 3D engine (reel repo) | `runtime/scene/`: `index.js` (scene and scroll), `materials.js`, `shapes.js`, `look-ground.js`, `look-env.js`, `atmosphere.js` (lamps, particles), `post.js` (bloom, depth of field) |

`compiler/compile.js` in the reel repo is the reference. If it and `reelc` disagree, `reelc` is wrong.

## Known limits

- **Not tested on real phones, Firefox, Safari or a real graphics card.** The 3D work was checked in Chromium with software drawing, so real frame rates are unknown. Open the five example scenes on a phone and a normal PC before showing them to people. `field` is the heaviest.
- Some hostile pages still take 0.5 to 0.7 seconds inside Kiln before they are refused. They run in a worker, so the server keeps answering.
- One Kiln server handles about 5,000 people online in normal use (measured; 7,500 overloads it). Going further needs several server processes. See [docs/LOAD-TEST.md](docs/LOAD-TEST.md).
- Kiln project names can hold only letters, digits, dot, dash and underscore, so it is `chair-shop`, not `Chair Shop`.
- A `.model.js` file's code runs in a Web Worker and is stopped after 10 seconds (an endless loop shows as a Problem). It has no `document` or `window` there, so it cannot draw on a page canvas or load image textures; use geometry, materials and `DataTexture`. The worker was checked in node only, not in a real browser.
- Google Fonts are blocked in the live preview by its security policy, so pages show a fallback font there. They load on the published page.
- Glass, ice and gem are the least convincing materials.
- Each `<scene>` uses one of the browser's limited WebGL slots. Keep a page to a few.
- Editors can replace a saved model of the same name; Viewers can look but not save.

## Left for you

1. Merge both branches. Cursor's open pull requests 1 to 3 conflict with the Kiln branch, so close or redo them.
2. In-app updates download from the releases of this repo. Pushing a tag like `v0.5.0` builds the Windows installer and the Linux AppImage on GitHub and publishes them (`.github/workflows/release-desktop.yml`). Install that once, and later versions arrive inside the app.
3. On the server set `KILN_TRUST_PROXY=1`, `KILN_RESEND_API_KEY` and `KILN_MAIL_FROM`. A production server needs the last two: they send the verification and password-reset emails.
4. Try the five example scenes on a real phone and PC.

## Plain VS Code edition

Kiln's editor is meant to look and behave exactly like VS Code (Dark Modern theme, same menus, labels, shortcuts and dialogs). The only differences are Kiln's own features.

- **Removed:** the team chat and channels, the Kiln AI panel, and the Run and Preview buttons on the run bar.
- **Extensions:** VS Code extensions from Open VSX or a `.vsix` file (themes, snippets, languages, grammars, web extensions). See "Extensions" in [README.md](README.md).
- **Kiln adds, only inside a created project:** project members with live cursors and project chat, and shared AI (each member connects their own API key and grants teammates a monthly cap). The automatic Personal workspace has none of these.
- **Brand:** a flame watermark in the empty editor.

Keyboard shortcuts are declared in [src/shell/vscode-keymap.js](src/shell/vscode-keymap.js) (VS Code's Windows defaults). `node --test src/shell/vscode-keymap.test.js` fails if a registered command's keys differ from that table, and prints the VS Code shortcuts Kiln does not implement yet. `node --test src/shell/menus-audit.test.js` checks the menu bar (top-level menus, registered commands, separators). `npm run test:desktop` checks that the installer excludes tests, data, databases and screenshots.

Known gaps: the Edit shortcuts (undo, copy, find and so on) are handled by Monaco, not by the registry; the list of unimplemented shortcuts is printed by the keymap test.

## Earlier notes

**Kiln Code (VSCodium-based, installed at %LOCALAPPDATA%\Programs\Kiln Code):** its leftover VSCodium logos (exe/taskbar icon, empty-editor watermark, code-icon.svg, code.ico) are replaced by `kiln-code/Apply-Kiln-Logos.ps1` in the project files; re-run it after Kiln Code updates.

**Latest change (2026-12-24):** every place that could show a non-Kiln logo now shows the flame: browser-tab favicon (`public/favicon.svg`), window and taskbar icon (`icon:` on both windows, AppUserModelId `dev.kiln.app`), the About box, and the Desktop/Start shortcuts (installer sets `IconLocation` to `resources\icon.ico`). `icon.png` and `icon.ico` ship in the app's resources. The `Kiln.exe` icon itself was already the flame. Code: `kiln-plain.bundle`, branch `icons` (on top of `plain`). Tests: client 258, desktop 253 pass. Windows build `Kiln-0.4.0-win.zip` (SHA-256 3432ab88...5848) is split into 7 parts with `Install-Kiln.cmd`.
