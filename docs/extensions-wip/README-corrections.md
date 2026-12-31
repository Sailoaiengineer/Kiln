# README.md corrections for the extensions branch

Each entry is the current line in README.md, then the replacement. Nothing else in README.md needs to change for this branch.

1. Opening paragraph. Current:
   "On its own it is plain: Explorer, Search, Source Control, terminal, run."
   Replace with:
   "On its own it is plain: Explorer, Search, Source Control, terminal, run. In the desktop app with a project on This computer, the editor is VS Code's own and extensions are available (see Extensions)."

2. "Editor" bullet under "What works". Current ends with:
   "...file types and icons for 95 languages (every language Monaco ships, plus Haskell, ...)."
   Add at the end of the bullet:
   "In the browser and on team servers this is Kiln's Monaco editor; in the desktop app with This computer, VS Code's own grammars and file icons do the highlighting."

3. "Plain VS Code edition", "Removed" bullet. Current ends with:
   "...the 3D modeler entry points, and the built-in extensions (Blender excepted)."
   Add after it, as a new sentence:
   "VS Code's extension system is only in the desktop app with This computer; see Extensions."

4. "Plain VS Code edition", opening paragraph. Current:
   "Kiln's editor is meant to look and behave exactly like VS Code ..."
   Add after the first sentence:
   "In the desktop app with This computer it is VS Code's own editor, so it is the same code; elsewhere Kiln's editor copies it."

5. Project layout table, row `server/`. Current module list:
   "`modules/` (auth, projects, sync, chat, ai, run, scene, github, history)"
   Replace with:
   "`modules/` (auth, projects, sync, chat, ai, run, scene, github, history, extensions, exthost)"

6. Project layout table, row `src/editor.js`. Current:
   "| `src/editor.js` | Monaco setup and the Kiln theme |"
   Replace with:
   "| `src/editor.js` | Monaco setup and the Kiln theme: the editor in the browser and on team servers |"

7. Project layout table, add two rows after the `src/editor.js` row:
   "| `src/vscode/` | VS Code's editor, side views and extensions for the desktop app with This computer. `start.js` chooses between it and `src/editor.js` |"
   "| `server/modules/exthost/` | Starts the extension engine and keeps each project's folder on disk in step with the project (desktop app only) |"

Not changed, but checked: the Configuration table (no server variable is added; `KILN_PROJECTS_DIR` is a desktop-app variable and is in the Extensions section; `KILN_ENGINE_DIR`, also desktop-only, is in HANDOFF.md); the Run it section; the Roadmap.
