# Extensions in Kiln

Extensions add small panels, status bar text and commands to Kiln. Open the Extensions view from the activity bar, or press Ctrl+Shift+X.

- **Built in:** TODO Tree, Code Stats, Markdown Preview, JSON Formatter, Snippet Vault and Themes Pack. Install one from the Available list. The choice is saved for the project and comes back after a restart.
- **Your own:** pick a `.js` or `.json` file with **Install from File** (Owner or Admin only). Kiln shows what the extension may do and the code, and nothing runs until you press **Allow and install**.
- **Honest limit:** extensions from the VS Code marketplace do not work in Kiln. Kiln runs only the extensions described here.

## A complete example

Save this as `hello-ext.js` and install it with **Install from File**:

```js
// kiln-permissions: ui:panel, status:item, commands
kiln.onActivate(() => {
  kiln.statusBar.set('Hello ext');
  kiln.ui.render('<div class="ext-section"><div class="ext-status" id="msg">Ready</div><button class="ext-btn" data-cmd="hi">Say hi</button></div>');
  kiln.onCommand('hi', () => kiln.ui.render('<div class="ext-section"><div class="ext-status">Hi from the frame</div></div>'));
});
```

It shows "Hello ext" in the status bar, and a panel with a button. The panel opens from the Extensions list (**Open**). The file name becomes the extension name (`hello-ext`).

A `.json` file works too. It holds one object:

```json
{"name": "Hello JSON", "version": "1.0.0", "description": "Says hello", "permissions": ["ui:panel"], "code": "kiln.onActivate(() => kiln.ui.render('<div class=\"ext-status\">Hello</div>'));"}
```

## The API

Your code runs with one object, `kiln`. Start all work in `kiln.onActivate`.

| Call | Needs | What it does |
| --- | --- | --- |
| `kiln.onActivate(fn)` | | Runs `fn` when the extension starts. |
| `kiln.on('files:changed', fn)` | | Runs `fn` when files are added, renamed or removed. |
| `kiln.on('editor:changed', fn)` | | Runs `fn` when the open file changes or is typed in. |
| `kiln.onCommand(id, fn)` | `commands` | Runs `fn(arg)` for a button with `data-cmd="id"` (and `data-arg` as `arg`). |
| `kiln.files.list()` | `files:read` | The paths of the project's named files. |
| `kiln.files.read(path)` | `files:read` | The text of a file, or `null`. |
| `kiln.files.write(path, text)` | `files:write` | Replaces a file. Kept in Version History. |
| `kiln.editor.getActiveFile()` | `files:read` | `{ path, content }` of the open file, or `null`. |
| `kiln.editor.insert(text)` | `files:write` | Adds text to the end of the open file. |
| `kiln.statusBar.set(text)` | `status:item` | Shows short text in the status bar. |
| `kiln.ui.render(html)` | `ui:panel` | Draws the panel. Rows with `data-open` and `data-line` open that file. |
| `kiln.theme.apply(colours)` | `ui:theme` | Changes the colour tokens listed below. |
| `kiln.esc(text)` | | Escapes text for `ui.render`. |

Panels are styled with classes such as `ext-list`, `ext-row`, `ext-main`, `ext-meta`, `ext-section`, `ext-kv`, `ext-btn` and `ext-empty`.

## Permissions

| Permission | Allows |
| --- | --- |
| `files:read` | Read named project files and the open file |
| `files:write` | Change named project files (each change is kept in Version History) |
| `ui:panel` | A panel in the Extensions view |
| `status:item` | Text in the status bar |
| `commands` | Commands for buttons in its panel |
| `ui:theme` | Colours: `--bg-app`, `--bg-panel`, `--bg-elev`, `--bg-sel`, `--bg-input`, `--bg-widget`, `--border`, `--border-strong`, `--text`, `--text-2`, `--text-3`, `--accent`, `--accent-h`, `--accent-soft`, `--focus`, `--link`, `--list-active`, `--list-hover`, `--statusbar-bg`, `--statusbar-fg` (hex or rgb/hsl colours only) |

A call without its permission is refused. A file install asks for each permission before it runs.

## Limits and rules

- Code: 256 KB. A `.js` or `.json` file: 256 KB. Up to 30 file-installed extensions per project.
- An extension cannot reach the internet, cannot see your sign-in, and cannot see another project.
- Unnamed `Untitled-N` drafts are private: extensions do not list, read or write them.
- Only an Owner or Admin can install from a file. Editors can turn on built-in ones. Viewers can only read.
- Extension code runs in its own sandboxed frame. Any HTML it draws stays in that frame, and links in it never navigate Kiln.
- A file-installed extension runs only in a browser where its exact code was allowed. Changed code asks again.
- The theme you pick comes back after a restart. Turn the extension off to get Kiln's own colours back.
