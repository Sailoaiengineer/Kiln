# Kiln

Kiln is a collaborative workspace for small game and 3D teams: code together with live cursors, message each other, share one AI assistant that everyone can see, and build simple 3D models without leaving the project.

**This is the v1 clickable prototype.** It runs on fake data with no backend. Nothing saves, syncs or calls a real service, and everything resets on reload.

![Project hub](docs/hub.png)
![Code workspace with live cursors and the chat panel](docs/code.png)
![3D modeler in full screen](docs/modeler.png)

## What you can click through

1. Sign in with GitHub, land on the project hub, open `kiln-app`.
2. Edit `App.tsx` while two simulated teammates type beside you.
3. Open the AI panel, ask it to add a typing indicator, watch it edit `ChatPanel.tsx`, view the diff, undo.
4. DM Alex a code snippet.
5. Open the 3D modeler, add a cube, scale it, paint it orange, save it to the library, add it to the project.
6. Invite a teammate by link as Editor, then change them to Viewer.
7. Connect an API key in Settings and grant Jamie access with a $20 monthly cap.

Screens use hash routes, so each has a shareable link: `#hub`, `#code`, `#modeler`, `#scm`, `#messages`, `#ai`, `#search`, `#prefs`, `#members`.

## Shared AI and provider terms

Teams share AI through **API keys**, never through someone's personal subscription. Consumer plans such as Claude Pro or ChatGPT Plus are licensed to one person. A member who connects a key sets a monthly cap per teammate, and teammates never see the key. In this prototype every AI reply is scripted and no key leaves the page.

## Run it

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # static site in dist/, works on GitHub Pages
```

Stack: Vite, vanilla JavaScript, [Monaco](https://github.com/microsoft/monaco-editor), [Three.js](https://threejs.org), [Lucide](https://lucide.dev) icons, Inter and JetBrains Mono.

## Project layout

| File | What it does |
| --- | --- |
| `src/main.js` | App shell, routing, every screen and flow |
| `src/editor.js` | Monaco setup, Kiln theme, simulated teammate cursors, AI edits and diffs |
| `src/modeler.js` | Three.js viewport, primitives, gizmos, materials, GLB export |
| `src/data.js` | Fake users, files, messages, AI thread and assets |
| `src/style.css` | Design tokens and all styles |

## Roadmap

- **v1 (this):** polished clickable prototype.
- **v2:** real accounts, Yjs realtime sync, AI gateway with encrypted keys and caps, run code in isolated containers, GitHub sync, live 3D co-editing, desktop app.
- **v3:** channels and calls, workspaces up to 50 people.

## License

[MIT](LICENSE)
