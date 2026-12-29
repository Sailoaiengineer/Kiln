# Kiln desktop app

The desktop app is an Electron 45 shell around the Kiln web app. It runs in one of two modes:

- **Local**: the app starts the Kiln server inside itself, on 127.0.0.1 with a random port, and keeps the data on this computer.
- **Team server**: the app loads a Kiln server that someone else runs, at an address you save in the app.

The code lives in `desktop/`. It is its own npm package, so Electron and electron-builder stay out of the web app's dependencies.

## Run it in development

Local mode serves the built web app from `dist/`, so build it once, then start the desktop app:

One command per line, the same in Windows PowerShell and a Linux terminal:

```
npm install
npm --prefix server install
npm --prefix desktop install
npm run build
npm --prefix desktop start
```

`npm run build` puts the web app into `dist/`, and the last line starts the app (`electron .` in `desktop/`).

Rebuild `dist/` after web changes. Local mode reads the server code in `server/` straight from the repo.

Tests:

```
npm --prefix desktop test
```

On Linux without a display, the e2e test needs xvfb: `xvfb-run -a npm --prefix desktop test`.

The e2e test (`desktop/test/e2e.test.js`) starts the real app with Playwright, signs up in local mode, creates a project and checks the security policy. It skips with a message when Linux has no `DISPLAY`. It also needs `dist/` built. It requires the `playwright` package and an installed Chromium, which are not listed in `desktop/package.json`, so they must be installed globally (or added as a dev dependency).

## Build installers

Every build first runs the web build (`npm --prefix .. run build`), then electron-builder. Installers go to `desktop/dist/`.

| Command | Output | Build host |
| --- | --- | --- |
| `npm --prefix desktop run dist:linux` | `Kiln-<version>.AppImage`, `kiln-desktop_<version>_amd64.deb` | Linux |
| `npm --prefix desktop run dist:mac` | `Kiln-<version>-arm64.dmg`, `-x64.dmg`, and the matching `.zip` files | macOS |
| `npm --prefix desktop run dist:win` | `Kiln Setup <version>.exe` (NSIS, x64) | Windows, or Linux with wine |
| `npm --prefix desktop run dist` | all of the above for the host | |
| `npm --prefix desktop run dist:linux -- --dir` | unpacked app in `desktop/dist/linux-unpacked/` for quick checks | Linux |
| `npm --prefix desktop run release:win` / `release:mac` / `release:linux` | the same builds, uploaded to the GitHub release (see [Publish an update](#publish-an-update)) | the matching OS |

The `dist:*` commands never publish (`--publish never`). The `release:*` commands publish to GitHub and need `GH_TOKEN`.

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

## Automatic updates

Installed builds look for a newer release and let the person update from inside the app. Updates come from the releases of the public repository `Sailoaiengineer/Kiln`. No token is ever built into the app.

- **When it checks.** About 10 seconds after the first window opens, then every 4 hours. Only packaged builds check. A background check that fails (offline, for example) is written to the log and nothing is shown.
- **In the page.** When a newer version exists, Kiln shows "Update available: Kiln 0.5.1" with a **Download and update** button, and an **Update available** item stays in the status bar. `window.kilnDesktop.update` gives the page the state. Pressing the button downloads the new version and reports progress. When it is ready, Restart to update quits Kiln after the local server has saved and closed, then starts the installer. Nothing is installed while the local server is still running, because the Windows installer closes Kiln itself if it is still open.
- **Later.** If the person does not restart, electron-updater installs a downloaded update when Kiln next quits. The installed app is not started again in that case.
- **Help > Check for Updates…** (the Kiln menu on macOS) checks now and uses native dialogs. It also works with a team server whose web app has no update banner.
- **Which installs update themselves.** Windows (the NSIS installer), the Linux AppImage, and macOS builds that are signed. The Linux deb package and an unpacked build cannot. For them the menu offers a button that opens the download page instead.

The page API (`desktop/preload.cjs`, the same for the local app and a team server's page):

```js
const off = window.kilnDesktop.update.onState((state) => {}); // state is called now, then on each change
window.kilnDesktop.update.download();                         // the person pressed Update
window.kilnDesktop.update.install();                          // the person pressed Restart to update
// state = { status: 'idle' | 'available' | 'downloading' | 'ready' | 'error', version, percent, message }
```

A failed download is shown as `error` with the version kept, and calling `download()` again retries it.

The NSIS installer must stay assisted (`oneClick: false`) with `allowToChangeInstallationDirectory: true`. An update runs the same assisted installer with `--updated`, which skips the pages that do not apply and keeps the install folder.

## Publish an update

1. **Choose the version** (for example `0.5.0`) and set it everywhere. The version in `desktop/package.json` is what updates compare, and it names the installers. Keep the other copies equal:
   - `desktop/package.json`: `npm --prefix desktop version 0.5.0 --no-git-tag-version`
   - `package.json` and `server/package.json`: `npm version 0.5.0 --no-git-tag-version` in the root and in `server/`
   - the `/api/health` version strings, which are written by hand in `server/app.js` and `browser/host.js` (`0.5.0` today)

   The new version must be higher than the installed one. Installed apps never downgrade and never take prereleases.
2. **Commit the version change** and push it.
3. **Windows and Linux, the easy way:** push the tag with two commands, `git tag v0.5.0`, then `git push origin v0.5.0`. The workflow `.github/workflows/release-desktop.yml` builds the Windows installer, then the Linux AppImage and deb, on GitHub, and publishes the release with the built-in token. It stops if the tag and `desktop/package.json` disagree. Skip step 4 unless you also ship macOS.
4. **Build and upload by hand, once per OS.** Set `GH_TOKEN` in the environment first: a fine-grained GitHub token that can read and write releases of `Sailoaiengineer/Kiln` only. Never put it in a file or in the repository.
   - Windows: `npm --prefix desktop run release:win` uploads `Kiln Setup 0.5.0.exe` and `latest.yml`.
   - macOS: `npm --prefix desktop run release:mac` uploads the DMGs, the zips and `latest-mac.yml`. Signing and notarization are needed for updates, see below.
   - Linux: `npm --prefix desktop run release:linux` uploads the AppImage, the deb and `latest-linux.yml`.

   Each run adds its files to the release for that tag, and the release is published straight away (`releaseType: release`).
5. **Check the release** on GitHub, in `Sailoaiengineer/Kiln`. Installed apps see only published releases. Check that each platform's `latest*.yml` file is attached. A platform without its file does not see the update.
6. **Test it.** Install the previous version, open Help > Check for Updates…, press Update, then Restart to update, and confirm the new version is shown.

### Unsigned builds

- **Windows.** Without `WIN_CSC_LINK` the installer is unsigned. Auto-update still runs, but Windows SmartScreen warns about the installer people download. A code-signing certificate removes that warning.
- **macOS.** electron-updater installs an update only into a signed app, so an unsigned or unnotarized Mac build cannot update itself. Pressing Restart to update then shows an error, and the person has to download the new DMG. Gatekeeper also blocks an unnotarized download. See the signing section above.
- **Linux.** The AppImage updates without a signature.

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
- The preload (`preload.cjs`) exposes `isDesktop`, `platform`, `version()`, `openServerPicker()`, `onDeepLink(fn)`, the sign-in calls and `update` (`onState`, `download`, `install`). It does not expose `ipcRenderer` or a generic channel. IPC handlers accept calls only from the expected window and frame, and the update channels only from the app window's top frame, so a team server's page can use the update API too.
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
| e2e (`test/e2e.test.js`) | signs up, creates a project, checks the page bridge and window.open |
| macOS arm64 `.app` | builds on Linux without signing; layout checked. DMG, zip, signing and notarization need macOS |
| Windows NSIS | the build reaches the installer step on Linux and stops there (no wine). Needs Windows or wine |
| Automatic updates, packaged Linux | the unpacked build from a clean `npm ci` has `updater.js` and electron-updater's runtime dependencies in `app.asar`, and `app-update.yml` names the GitHub repo with no token. A packaged run against a local feed on 127.0.0.1 went through check, error, retry, ready, the menu's restart and the install (the AppImage was replaced) |
| Automatic updates, unsupported install | without `APPIMAGE` nothing is checked, Check for Updates shows the download-page dialog, and Restart to update does nothing |
| Updates on Windows and signed macOS | not run here: needs Windows, and a signed macOS build |
