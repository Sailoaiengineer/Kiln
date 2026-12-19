# Kiln: VS Code-style workbench

Kiln now looks and works like a VS Code workbench (Dark Modern theme), with every Kiln feature kept and branded Kiln.
Kiln is not affiliated with Microsoft. Icons are Codicons (CC BY 4.0), see NOTICE.

## Layout
- Title bar: Kiln flame mark, menu bar (File, Edit, Selection, View, Go, Run, Terminal, Help), command center, collaborators, Share, layout toggles, notifications.
- Activity bar: Explorer, Search, Source Control, Extensions, 3D Modeler, Kiln AI, Chat, Projects; Accounts and Manage at the bottom.
- Primary side bar views: Explorer (Open Editors + project tree), Search (match case, whole word, regex, replace), Source Control (GitHub sync), Extensions, Kiln AI, Chat (channels and DMs). Resizable, Ctrl+B hides it.
- Editor area: tabs, breadcrumbs, Monaco with the Dark Modern colours, the 3D modeler as a split editor group, empty editor with the Kiln watermark.
- Panel: Problems, Output, Debug Console (preview console), Terminal (with sharing). Ctrl+J / Ctrl+`.
- Secondary side bar: Team chat.
- Status bar: Kiln remote item, branch, problems, collaborators, Ln/Col, spaces, encoding, EOL, language, AI runs.
- Command palette (Ctrl+Shift+P, F1) and Go to File (Ctrl+P) read every command from src/shell/commands.js.
- Welcome page, Settings editor (with Appearance > Color Theme: Kiln Dark Modern or Kiln Dark+), VS Code-style notifications and dialogs.
- The ambient 3D background is now off by default: "Kiln: Toggle Ambient 3D Background" turns it on.

## AI sharing
Kiln shares provider API keys with per-member grants and monthly caps. Personal ChatGPT or Claude subscriptions stay self-only,
because sharing them breaks those providers' terms. Settings > Kiln AI says so.

## Code
- src/shell/: commands.js (registry), keybindings.js, menubar.js, statusbar.js, layout.js, palette.js, palette-model.js
- src/theme.js (themes), src/brand.js (the watermark: change it here), src/icons.js (Codicons), src/search-model.js
