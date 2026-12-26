# Kiln as a Claude app (artifact)

Kiln's own server runs inside the page: SQLite is sql.js (WebAssembly), node:* imports resolve to shims in `shims/`,
and `bridge.js` routes the client's `/api` fetches and `/ws`, `/yjs` sockets to it in memory.

- Build: `npx vite build -c vite.app.config.js`, then rename `dist-app/app.html` to `index.html` and publish the folder.
- Capabilities declared: desktop (Install as app), db + user (private per-person save of the SQLite file), sample (AI via Claude), ui.
- AI: the server's Ollama slot points at `http://claude.local`, which `claude-ai.js` answers with the viewer's Claude.
- Sign-in: automatic with the viewer's Claude account (`claude-signin.js`, user capability with profile + email). Google/GitHub OAuth can't work here.
- The key that encrypts saved AI keys stays in this browser (`localStorage`), not in the SQLite file uploaded to the per-person store. An older database that still holds the key is migrated once so existing keys keep opening.
- The signed-in local account is marked verified because no mail leaves the app. Other accounts in the same database are not blanket-verified.
- Left out: run/terminal/preview (needs Docker or a real machine), GitHub sync, mail, multi-user collaboration.
