# Kiln desktop app

The desktop app is an Electron 45 shell around the Kiln web app. It runs in one of two modes:

- **Local**: the app starts the Kiln server inside itself, on 127.0.0.1 with a random port, and keeps the data on this computer.
- **Team server**: the app loads a Kiln server that someone else runs, at an address you save in the app.

The code lives in `desktop/`. It is its own npm package, so Electron and electron-builder stay out of the web app's dependencies.

## Run it in development

Local mode serves the built web app from `dist/`, so build it once, then start the desktop app:

```bash
npm install && (cd server && npm install) && (cd desktop && npm install)
npm run build                       # the web app into dist/
npm --prefix desktop start          # electron . in desktop/
```

Rebuild `dist/` after web changes. Local mode reads the server code in `server/` straight from the repo.

Tests:

```bash
cd desktop && npm test                       # node:test
cd desktop && xvfb-run -a npm test           # on Linux without a display, the e2e test needs xvfb
```

The e2e test (`desktop/test/e2e.test.js`) starts the real app with Playwright, checks that This computer opens as the local account with no sign-in, creates a project and checks the security policy. It skips with a message when Linux has no `DISPLAY`. It also needs `dist/` built. It requires the `playwright` package and an installed Chromium, which are not listed in `desktop/package.json`, so they must be installed globally (or added as a dev dependency).

## Build installers

Every build first runs the web build (`npm --prefix .. run build`), then electron-builder. Installers go to `desktop/dist/`.

| Command | Output | Build host |
| --- | --- | --- |
| `npm --prefix desktop run dist:linux` | `Kiln-<version>.AppImage`, `kiln-desktop_<version>_amd64.deb` | Linux |
| `npm --prefix desktop run dist:mac` | `Kiln-<version>-arm64.dmg`, `-x64.dmg`, and the matching `.zip` files | macOS |
| `npm --prefix desktop run dist:win` | `Kiln Setup <version>.exe` (NSIS, x64) | Windows, or Linux with wine |
| `npm --prefix desktop run dist` | all of the above for the host | |
| `npm --prefix desktop run dist:linux -- --dir` | unpacked app in `desktop/dist/linux-unpacked/` for quick checks | Linux |

Apple builds only work on macOS, because the DMG and code signing need Apple's tools.

Icons: `desktop/build/icon.svg` is the source. `desktop/build/icon.png` (1024x1024) is rendered from it by `npm --prefix desktop run icon`, which uses Playwright's Chromium. electron-builder makes the `.icns`, `.ico` and Linux icons from the PNG. Commit the PNG.

### What goes into the package

The packaged app has this layout (`process.resourcesPath` is the `Resources` folder on macOS, the `resources` folder elsewhere):

```
resources/app.asar          main.js, preload, picker, security, settings and the other desktop modules
resources/dist/             the built web app (index.html, assets/)
resources/server/           the Kiln server (app.js, lib/, modules/, package.json)
resources/server/node_modules/  the server's runtime dependencies
```

`main.js` and `server-host.js` read these two folders when the app is packaged. Server tests, `*.db` files and the server's `data/` folder are left out.

## Code signing and notarization

No secrets are in the repository. electron-builder reads signing credentials from environment variables when you build.

**macOS**

- Signing: `CSC_LINK` (path or base64 of a Developer ID Application `.p12`) and `CSC_KEY_PASSWORD`. Or install the certificate in the keychain and leave both unset.
- Notarization runs when these are set: `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. Or use `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` instead.
- Without a certificate, set `CSC_IDENTITY_AUTO_DISCOVERY=false` to skip signing on purpose. Gatekeeper then blocks the app until each user allows it in System Settings.
- The app uses the hardened runtime (`mac.hardenedRuntime: true`), which notarization requires.

**Windows**

- `WIN_CSC_LINK` (path or base64 of a code-signing `.pfx`) and `WIN_CSC_KEY_PASSWORD`. Without them the installer is unsigned and Windows SmartScreen warns.

**Linux**

- The AppImage and deb are not signed. Sign the release checksums if you publish them.

## Local and team modes

On first start the app shows a server picker: **This computer** (local) or a server address. The choice is saved in `settings.json` and can be changed from **File > Switch server** (Ctrl+Alt+S, Cmd+Alt+S on macOS).

- **Local.** `main.js` calls `startLocalServer()` in `server-host.js`. It creates the data folder if needed, keeps a generated 32-byte key in `secret.key` (mode 0600), listens on 127.0.0.1 on a free port, and loads that URL. The server's sandbox is `docker` when `docker info` answers, otherwise `process`. The `process` sandbox runs code on this computer with no filesystem or network isolation, the same as `npm run server` in development.
- **Team server.** The address must be `https://`. `http://` is allowed only for `localhost`, `127.0.0.1` and `[::1]`. Addresses with a path, query, fragment or username/password are refused. The app keeps up to 20 saved servers.

## Where data lives

Electron's `userData` folder, which the app names `Kiln`:

| OS | Folder |
| --- | --- |
| macOS | `~/Library/Application Support/Kiln/` |
| Windows | `%APPDATA%\Kiln\` |
| Linux | `~/.config/Kiln/` |

Inside it:

- `settings.json`: mode, saved servers, last active server, window size and position.
- `kiln/kiln.db`: the local database (accounts, projects, chat, saved AI keys encrypted).
- `kiln/secret.key`: the key that decrypts saved AI API keys. **Back it up with the database.** Without it the saved keys cannot be read. The app never overwrites a corrupt key file.
- `kiln/data/`: run workspaces and uploaded 3D assets.

To test with a clean profile, start the app with `--user-data-dir=<folder>`. The e2e test does this.

## Security model

The web app runs in a sandboxed renderer and talks to the desktop shell only through `window.kilnDesktop`.

- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `nodeIntegrationInWorker: false`, `webviewTag: false`, `webSecurity: true`. The page has no `require` or `process`.
- The preload (`preload.cjs`) exposes `isDesktop`, `platform`, `version()`, `openServerPicker()`, `onDeepLink(fn)`, and `localSecret()` (local mode only, see below). It does not expose `ipcRenderer` or a generic channel. IPC handlers accept calls only from the expected window and frame.
- Local sign-in (This computer): the app opens as the one local account with no sign-in screen. The main process gives the app window a new random secret for each request (`kiln:local:secret`). The server keeps only its SHA-256 hash, in memory, and `POST /api/auth/local` trades the secret for a session once, compared in constant time. A wrong or used secret is refused. The secret is never written to disk, logged, or put in the address bar. The route is off on a team server, and it refuses with 409 when the local database has two or more accounts, which then keep the normal sign-in screen.
- Navigation stays on the app's origin. Other `http(s)` and `mailto:` links open in the system browser. Everything else is denied.
- Pop-ups (`window.open`) never create an Electron window. Every `http(s)` pop-up opens in the system browser, including a same-origin one such as a preview in a new tab.
- Sign-in with GitHub or Google runs in the app window, because the server's state cookie is stored in that window's session. The app window may load the provider's pages only after it has been sent to the provider's authorize URL whose `redirect_uri` is the app's own callback. Only that provider's host is allowed (`github.com` or `accounts.google.com`), only over https without credentials, and only for 10 minutes or until the flow returns to the app. Any other provider page still opens in the system browser. The provider's pages run with the same preload as the app, but the preload's IPC handlers accept calls only from the app origin, so they do nothing for the provider page.
- The GitHub import (`Connect with GitHub` in Source control) uses the same rule, because it starts from the same authorize URL.
- Permissions: the app grants `clipboard-sanitized-write`, `notifications` and `fullscreen`, and only to its own origin. All other permissions and device access (USB, HID, serial) are denied. Permission checks use the same rule.
- Webviews are blocked, and `will-attach-webview` is cancelled.
- The picker window is a local file page with its own preload and channels.
- The shell logs no URLs: a failed external open is logged without its address, because invite links carry tokens.
- The local server listens on 127.0.0.1 only, so other computers cannot reach it. A team server is only as safe as its own deployment.

### Deep links

`kiln://invite/<token>` opens the invite flow and `kiln://open/<projectId>` opens a project. The app accepts only the exact shapes `kiln://invite/<token>` (16 to 128 URL-safe characters) and `kiln://open/p_<12 URL-safe characters>`. Other links are ignored. The link is passed to the page as a route (`#invite=` or `#open=`), and the preload checks it again before the page sees it.

The scheme is declared at build time (`build.protocols`: the `MimeType` entry of the Linux `.desktop` file, `CFBundleURLTypes` on macOS). The app also calls `setAsDefaultProtocolClient('kiln')` on every start.

## Verified

| Check | Result |
| --- | --- |
| Linux unpacked build (`--dir`) | builds, `KILN_SMOKE_OK` under xvfb |
| Linux AppImage | builds, `KILN_SMOKE_OK` under xvfb (run with `APPIMAGE_EXTRACT_AND_RUN=1`) |
| Linux deb | builds, the installed payload `/opt/Kiln/kiln` gives `KILN_SMOKE_OK` |
| e2e (`test/e2e.test.js`) | opens as the local account, creates a project, checks the page bridge and window.open |
| macOS arm64 `.app` | builds on Linux without signing; layout checked. DMG, zip, signing and notarization need macOS |
| Windows NSIS | the build reaches the installer step on Linux and stops there (no wine). Needs Windows or wine |
