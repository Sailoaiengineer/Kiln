# Kiln v4 release notes (2026-12-19)

Built on the verified v3 release candidate (`fixes` b60d7ab). One branch per task (t1 to t10), merged into `v4`.

## What is new
- **Team channels, complete.** Browse and join public channels, leave them (#general stays), edit name and topic (creator or Admin), see members, add and remove people in private channels (creator or Admin). Public channels now have real membership, so the sidebar lists only the ones you joined. Migration `chat-005` adds existing project members to existing public channels.
- **Shared terminals.** The owner of a terminal can share it as "view" or "editors can type". Teammates open it as an extra tab with the last 64 KB of output. Viewers never type, and the role is re-checked on every keystroke. Removing or demoting someone ends their attachment.
- **Version history and rollback.** A version of a file is saved after 30 s without edits (at most every 5 min while typing), on delete and rename, and at shutdown. The History panel shows versions with authors and a side-by-side diff; Restore saves the current text first so it can be undone. Deleted files can be restored. Keeps 50 versions per file, 30 days, 50 M characters per project; the newest version of a live file is always kept.
- **Email verification and forgot password.** Signup sends a verify link; a banner reminds unverified users. "Forgot password?" on the sign-in screen sends a reset link; a reset signs the account out everywhere. OAuth sign-in can now link to a password account, but only when both sides have a verified email.
- **More AI providers.** Google Gemini and Mistral (your own API key, same grants and caps), and local Ollama models when the server operator sets `KILN_OLLAMA_URL`. Prices from the providers' official pages on 2026-12-19.
- **Preview debugging.** Console input that runs code inside the preview, clickable file:line links in errors, level filters with counts, repeat grouping, failed fetch and XHR calls logged, device sizes (Mobile, Tablet, Desktop) and "Preserve log".
- **Fixes.** An unread badge that arrived during a chat refresh was lost. Edits no longer stall the server for ~200 ms each when a project is near the 2,000-file or 50 MB cap (now under 1 ms p95).

## New settings (see DEPLOY.md)
- `KILN_MAIL_TRANSPORT` (`console` in dev, `resend` in production), `KILN_RESEND_API_KEY`, `KILN_MAIL_FROM` (a sender Resend has verified).
- `KILN_OLLAMA_URL`, `KILN_OLLAMA_MODELS` (optional).

## Upgrade notes
- **Production now refuses to start without mail settings.** Set the three mail variables, or set `KILN_MAIL_TRANSPORT=console` on purpose (reset links then go to the server log, so only do that where nobody else can read the log).
- Back up the database first. New migrations: `auth-002` (email verified flag, tokens), `ai-002` (rebuilds the key table to allow new providers), `chat-005`, `history-001`.
- `GET /api/ai/models` changed shape: `{ models, ollama: { enabled } }`. Upgrade clients and server together.
- The size-cap check reads Yjs internals; it is pinned by the lock file to yjs 13.6.33. Run the sync fuzz test (`server/modules/sync/sync.test.js`) before upgrading Yjs.

## Known limits
- Watchers of a shared terminal see it at the owner's width and must reopen the tab after a disconnect.
- Ollama costs $0, so the monthly dollar cap never stops it; the per-user request rate limit still applies.
- If a channel is created through the API before anyone opens chat, #general is not created for that project.
- The History panel covers most of the editor while it is open.
