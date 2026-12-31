## Extensions

Extensions work in one place: the Kiln desktop app, with the project on **This computer**. There the editor is VS Code's own workbench, and the Extensions view shows installed extensions and the store. Everywhere else (the browser, a team server, or a team server opened in the desktop app) the editor is Kiln's own, and the Extensions view says why extensions are off.

| Where you use Kiln | Editor | Extensions |
| --- | --- | --- |
| Desktop app, This computer | VS Code's editor and workbench | Yes |
| Desktop app, team server | Kiln's editor | No |
| Browser, any server | Kiln's editor | No |

- **Store:** Open VSX (`open-vsx.org`). Installing needs internet access. Extensions published only to Microsoft's marketplace are not available. Automatic updates and extension recommendations are off.
- **Project folder:** each project is also a folder on disk, named `<project name>-<project id>`, in `Kiln Projects` inside your home folder (`%USERPROFILE%\Kiln Projects` on Windows). Changes sync both ways while the project is open in the editor. Folders named `node_modules`, `__pycache__`, `venv` and `target`, and `.env` files, stay on your computer and are not shared with the team. To use another folder, set `KILN_PROJECTS_DIR` before you start the app.
- **Extension data:** the `extensions` folder inside the app's data folder. On Windows that is `%APPDATA%\Kiln\extensions\`; on macOS `~/Library/Application Support/Kiln/extensions/`; on Linux `~/.config/Kiln/extensions/`. Installed extensions are in `extensions\`, the editor's settings in `data\`, and the sync state in `mirrors\`.
- **Uninstall one extension:** in the Extensions view, open the extension and choose Uninstall. This is VS Code's own command. It has not been tested in this build.
- **Remove every extension:** quit Kiln, then delete the `extensions` folder above. Project folders are not touched; delete them yourself if you want them gone.
- **Not supported:**
  - Extensions in the browser or on a team server.
  - Any store other than Open VSX.
  - VS Code's bottom panel (terminal, problems, output) and secondary side bar. Kiln's own terminal and Run button are used instead.
  - Sandboxing. An extension runs with your user's rights and can read, change and run anything you can. Install only extensions you trust.
- If the extension engine is missing from the app, the Extensions view shows the reason and the editor falls back to Kiln's own.
