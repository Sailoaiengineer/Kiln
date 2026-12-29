# Kiln

Kiln is a code editor in your browser that looks and works like VS Code, built for small teams. Make a project, send an invite link, and everyone edits the same files live with their own cursor. Code runs on the server in 34 languages, web pages preview as you type, and VS Code extensions install from [Open VSX](https://open-vsx.org).

Kiln also builds pages in [Reel](https://github.com/Sailoaiengineer/reel), a small tag language for 3D scroll websites, with a fast compiler written in Rust (`reelc/`).

![Kiln's welcome page](docs/images/welcome.jpg)

![A LaTeX file coloured by an extension, with the Monokai theme from Open VSX](docs/images/extension-theme.jpg)

## Install the desktop app

Download it once from the [releases page](https://github.com/Sailoaiengineer/Kiln/releases/latest):

- **Windows:** `Kiln Setup 0.5.0.exe` (the number is the version). Run it and follow the steps. Windows may warn that the app is from an unknown publisher, because the installer is not signed yet: choose **More info**, then **Run anyway**.
- **Linux:** `Kiln-0.5.0.AppImage`. Make it runnable once, then start it:

  ```
  chmod +x Kiln-0.5.0.AppImage
  ./Kiln-0.5.0.AppImage
  ```

You only download Kiln once. When a new version is out, Kiln shows **Update available** in the bottom right and in the status bar. Press **Download and update**, then **Restart**, and Kiln opens again on the new version with your work saved. You can also check by hand with **Help > Check for Updates…**. The Linux `.deb` package cannot update itself, so use the AppImage if you want updates inside the app.

## Run it from the source code

You need [Node.js](https://nodejs.org) 22 or newer and Git. Each line below is one command, and they work the same in Windows PowerShell and a Linux terminal. Run them one at a time:

```
git clone https://github.com/Sailoaiengineer/Kiln
cd Kiln
npm install
npm --prefix server install
npm run build
npm run server
```

Then open http://localhost:8787. `npm run build` builds the web app into `dist/`. A copy run from the source code does not update itself: to get new changes, run `git pull`, `npm install`, `npm --prefix server install` and `npm run build` again, then `npm run server`.

Sign up with any email and password. On your own machine no email is sent: the verification link is printed in the server's terminal. It points at port 5173 (the dev server), so change it to 8787 before you open it. Or set the address before you start the server:

- Windows PowerShell: `$env:KILN_PUBLIC_URL = "http://localhost:8787"`, then `npm run server`
- Linux: `export KILN_PUBLIC_URL=http://localhost:8787`, then `npm run server`

To run code in a language, that language must be installed on your machine (for example `python3`, `node`, `gcc`). For a shared server, use Docker instead; read [How code runs](#how-code-runs-read-before-deploying) and [docs/DEPLOY.md](docs/DEPLOY.md) first.

For UI work with hot reload, run `npm run server` in one terminal and `npm run dev` (http://localhost:5173) in another. Vite forwards API and live traffic to the server.

Desktop app from the source code: after `npm run build`, run `npm --prefix desktop install`, then `npm run desktop`. See [docs/DESKTOP.md](docs/DESKTOP.md).

Tests: `npm test` (web app), `npm --prefix server test` (server; slow, it compiles and runs real programs), `npm run test:desktop` (desktop app).

## What works

- **Accounts:** email and password, email verification and password reset. GitHub and Google sign-in once you add your own OAuth keys ([docs/SIGN-IN-SETUP.md](docs/SIGN-IN-SETUP.md)).
- **Projects and roles:** Owner, Admin, Editor and Viewer. Invite links carry a role. Viewers can read but not edit.
- **Live co-editing:** files sync through Yjs, so everyone sees each other's cursors and edits as they type.
- **Editor:** Monaco (the editor inside VS Code) with VS Code's menus and Windows keyboard shortcuts, and file icons and colours for 95 languages.
- **Run code:** Python, JavaScript, TypeScript, Rust, C, C++, Go, Java, Ruby, PHP, Bash, C#, Kotlin, Swift and 20 more. Press Ctrl+Enter or F5. Compiler errors show as red squiggles and in the Problems tab. The full list is in [docs/DEPLOY.md](docs/DEPLOY.md#languages-and-entry-files).
- **Terminal:** a restricted shell on your own machine, or a real shell inside a container in Docker mode, with optional sharing (view only, or editors can type).
- **Live preview:** `index.html` and everything it loads, in a sandbox, with a console, clickable `file:line` errors and device sizes.
- **Extensions:** themes, snippets, languages and web extensions from Open VSX or a `.vsix` file. Details below.
- **Reel pages and 3D models from code:** `.reel` pages compile and preview in place; `.model.js`, `.model.py` and `.model.reel` files open in a 3D viewer. Details below.
- **GitHub sync:** import a repo, see changes side by side, commit, push and pull (text files under 1 MB).
- **Version history:** automatic snapshots, side-by-side diff, restore, and getting deleted files back.
- **Desktop app:** Electron, with the server built in so your files stay on your computer, or connected to a team server.

Not finished yet: the server has team chat and shared AI (each member brings their own API key and grants teammates a monthly cap), but the app has no screen for them at the moment.

## Extensions

Kiln installs VS Code extensions from [Open VSX](https://open-vsx.org), the open extension registry, or from a `.vsix` file.
Open the Extensions view (Ctrl+Shift+X), search, and press Install. The upload button at the top of the view installs a
`.vsix` file. Extensions belong to each person and follow them into every project.

- **Works:** colour themes (the editor and Kiln's own colours), snippets, languages (file names, comments, brackets,
  indenting) and their TextMate grammars (syntax colours), and web extensions, the ones whose `package.json` has a
  `browser` entry. Web extension code runs in a sandboxed worker with no network, no access to Kiln's page or session,
  and a part of the VS Code API: commands, messages, input boxes, quick picks, status bar items, the active editor and
  its edits, completion, hover, formatting and go-to-definition providers, problems (squiggles), settings, saved state,
  and the project's files.
- **Does not work:** extensions that need VS Code's Node.js extension host (most linters, formatters and language
  servers, such as ESLint, Prettier and Python), webviews, tree views, terminals, debugging and tasks. Kiln says so when
  you install one, and keeps any theme, snippet or language part that still works.
- **Registry:** `KILN_OPENVSX_URL` (default `https://open-vsx.org`). Set it to another Open VSX server, or to an empty
  value to turn search and install by name off; `.vsix` upload still works. Microsoft's Marketplace is not used: its terms
  allow it only in Microsoft's own products.

## 3D models from code

A model is a file named `<name>.model.js`, `<name>.model.py` or `<name>.model.reel`. Select it and press Run (F5): the model
opens in an orbit viewer in the preview pane, and the GLB is saved to the project's asset library as `<name>`. Running it
again replaces that library entry (scene objects that used it are pointed at the new file). **New 3D Model...** in the
File menu makes a starter file; **Open 3D Modeler** in the View menu opens the scene modeler.

- **JavaScript** (`.model.js`): `import * as THREE from 'three'` and `export default function () { ... }`. Return a
  `THREE.Object3D`, or an array of node specs. The code runs only in the sandboxed preview frame, never in Kiln's page.
  One file: relative imports do not resolve.
- **Python** (`.model.py`): `import kiln3d as k`, then `k.Scene()`, `k.Mesh(shape, material=..., pos=...)`, `k.Group`,
  `k.custom(vertices, faces)`, `k.lathe` and `k.extrude`, ending with `scene.export()`. kiln3d is standard-library Python,
  copied into the run's workspace; it runs in the same sandbox as every Python file, so Viewers cannot run it.
- **Reel** (`.model.reel`): 3D nodes (`<mesh>`, `<group>`, `<lamp>`, ...), with or without a surrounding `<scene>`.

Viewers can look at JavaScript and Reel models but cannot save them. Models are limited to 20 MB, like uploaded GLB files.

**Using a saved model on a page.** Copy the import line from the modeler's asset library (the copy button on each saved
model) and paste it on a Reel page, alone on its line:

```
import from modeler (Project name) (model name)
```

The model name can be left out when the project has one saved model. A page's import resolves against the projects you can
open now, so a project you lose access to stops working at once. Run on a `.reel` page reports unresolved imports in
Problems with their names. Two projects you can open with the same name are an error; rename one.

## Shared AI and provider terms

Teams share AI through **API keys**, never through someone's personal subscription. Consumer plans such as Claude Pro or ChatGPT Plus are licensed to one person, so Kiln has no way to connect one.

Kiln works with Anthropic (Claude), OpenAI (GPT), Google Gemini, and Mistral through their API keys. Prices per million tokens are listed in the model picker. A server can also offer local models through **Ollama** (`KILN_OLLAMA_URL`): no key and no cost, and grants still apply. See [docs/DEPLOY.md](docs/DEPLOY.md) for the variables.

## Configuration

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `8787` | HTTP port |
| `HOST` | `127.0.0.1` (dev), `0.0.0.0` (production) | Address to listen on |
| `NODE_ENV` | | Set to `production` for real deployments |
| `KILN_DB` | `kiln.db` | SQLite database file |
| `KILN_DATA` | `data` | Run workspaces and uploaded 3D assets |
| `KILN_PUBLIC_URL` | `http://localhost:5173` | Public URL, used in invite links and OAuth redirects |
| `KILN_SECRET_KEY` | generated in dev | 64 hex characters (32 bytes) that encrypt saved API keys. **Required in production.** Generate one with `openssl rand -hex 32` |
| `KILN_SANDBOX` | `process` (dev), `docker` (production) | How user code runs, see below |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | | Turns on GitHub sign-in and "Connect with GitHub" for repo sync |
| `KILN_MAX_MEMBERS` | `50` | Members allowed per project |
| `KILN_TRUST_PROXY` | off | Set to `1` behind a reverse proxy so rate limits use the real client IP |
| `KILN_DOCKER_RUNTIME` | | Optional container runtime for code runs, such as `runsc` (gVisor) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | | Turns on Google sign-in |
| `KILN_MAIL_TRANSPORT` | `console` (dev), `resend` (production) | Email delivery transport; production refuses to start without Resend settings unless set to `console` |
| `KILN_RESEND_API_KEY` | | Resend API key, required when `KILN_MAIL_TRANSPORT=resend` |
| `KILN_MAIL_FROM` | | Verified Resend sender address, required when `KILN_MAIL_TRANSPORT=resend` |
| `KILN_OLLAMA_URL` | | Optional base URL of a local Ollama server |
| `KILN_OLLAMA_MODELS` | | Optional comma-separated list of Ollama model names to offer |

## How code runs (read before deploying)

- **`docker` (production):** every run gets its own container with no network, a read-only root filesystem, and memory, CPU, process and file-size limits. Pull the images first with `scripts/pull-images.sh` (about 32 GB on disk; the list is in the script).
- **`process` (dev only):** runs the host's toolchains with resource limits, and as the `nobody` user when the server runs as root. It does **not** isolate the filesystem or network, so only use it on your own machine. The server listens on localhost by default for this reason, and warns if you expose it.
- When the server runs as root in process mode, the `nobody` user must be able to enter every folder above `KILN_DATA`. If it can't, the server prints a warning at startup naming the folder.

## Project layout

| Path | What it does |
| --- | --- |
| `server/` | Node server: `lib/` (config, database, HTTP, WebSocket hub) and `modules/` (auth, projects, sync, run, extensions, scene, github, history, ai, chat) |
| `src/main.js` | App shell, routing and every screen |
| `src/shell/` | The VS Code look: menus, keyboard shortcuts, command palette, side bar |
| `src/editor.js` | Monaco setup and the Kiln theme |
| `src/sync/` | Live co-editing (Yjs) and the Monaco binding |
| `src/run/` | Run panel, terminal, problems, live preview, 3D model files |
| `src/extensions/` | Extensions view and the sandboxed extension host |
| `src/scm/` | Source control and GitHub import |
| `src/history/` | Version history and restore |
| `src/scene/`, `src/modeler.js` | 3D scene sync, asset library and the click-to-build modeler |
| `reelc/` | The Reel compiler in Rust (also built to WebAssembly for the server) |
| `desktop/` | Electron desktop app and installer |
| `docs/` | Deploying, desktop app, sign-in setup, load test, security review, architecture notes |

## Contributing

Bug reports and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first; issues marked **good first issue** are a good place to start.

## Credits

- Icons: [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, CC BY 4.0. Lucide icons, ISC. Kiln is not affiliated with or endorsed by Microsoft. See [NOTICE](NOTICE).

## License

[MIT](LICENSE)
