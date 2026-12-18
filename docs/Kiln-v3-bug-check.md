# Kiln v3 release candidate | 18 December 2026

The fixes branch includes the three unfinished branches and follow-up changes. This is a source candidate for testing. No production deployment, GitHub publication or signed installer was made.

## Findings from the original review

The numbers below match the 49-item report. Implementation status does not certify an end-to-end pass.

| Findings | Changes in the candidate | Verification still needed |
|---|---|---|
| 1, 5 | Malformed request handling and upload authorization before reading and again before processing | Full server and WebSocket integration |
| 2, 3, 25, 38–41 | Settings tabs, editor remount, Run and 3D cleanup, switch guards, invite state, shortcut handling, rename tabs and project role | Real sign-out/in, project switching and Settings in the browser |
| 4 | Terminal shutdown on removal and demotion | Process and Docker terminal sessions |
| 6, 7, 21, 22 | Desktop link listener, provider redirect rules, browser previews and preferred local port | Electron, real providers and relaunch. An occupied port still requires a fallback. Provider restrictions may prevent embedded sign-in. |
| 8, 13, 28–30 | AI grant expiry, fences, partial streams, timeouts and paths with spaces | Provider and DOM tests |
| 9, 31–34 | Invite authority and listing, first password, member privacy, transfer and leave flow | Full auth and project integration |
| 10–12, 37, 42, 43 | Serialized document budget, file limits, live socket and cursor limits, preview reads, autosave retries and terminal sync errors | Run sync tests and repeat the 50-user test, including large documents. Rejected clients must preserve unsaved text before reload. |
| 14–17, 35, 36 | Git modes, concurrent pull check, size and count checks, legacy oversized merge base handled as a conflict, branch validation | Live GitHub, large legacy projects and overlapping pulls |
| 18, 19, 27, 44–47 | Mentions, batched subscriptions, persistent retry IDs, history reconciliation, private names and membership, thread typing | WebSocket delivery and reconnect tests. The extra DM refresh race has a passing client test. |
| 20, 48 | The supplied language branch already passes the run directory. Added Windows and encoded URL support and expanded parsing to the runner’s 1 MiB output ceiling. | End-to-end Problems panel with all runtimes |
| 23, 24, 49 | Commit snapped-back fields, respect locks during deletion and gate undo and redo by role | Two users in the 3D view and live demotion |
| 26 | Renames preserve Y.Text identity through the kilnPath attribute. The client, server, AI edit application and preview resolve logical paths. | Run the new two-document regression and verify live Monaco editing with two users. |

## Upgrade considerations

Back up the SQLite database and project data first. Upgrade clients and server together. Older clients can display a renamed file under its original storage key. A reused path can have a generated storage key. Concurrent name collisions get a recovery name. Chat migrations add a client request ID and encode private names under a channel-specific internal key. Private channels can now share a display name. Rollback requires the matching backup.

Run now accepts up to 2,000 files to match GitHub import and shared editing, up from 500. Validate resource usage before rollout. Live editing permits 20 Yjs sockets per user independently of chat. Presence frames are capped at 8 KiB. Preview reads share a 300-per-10-second budget per issuing user. Near capacity the server can clone the document for validation, which needs load testing.

## Verification on Windows with Node 24.20.0

Focused run after fixes had 252 passes, 17 skips and zero failures across 269 tests. These overlap the broader attempts. Reproduce from the project root with the following command.

    node --test server/modules/run/diagnostics.test.js server/modules/github/sync-engine.test.js server/modules/chat/store.test.js server/lib/http.test.js src/chat/store.test.js src/modeler-model.test.js desktop/test/security.test.js desktop/test/settings.test.js

Earlier full-suite attempts were incomplete. Client had 200 passes and eight failed test files. Desktop had 242 passes, six failures and two skips. Missing packages included ws, yjs, three, lucide and Playwright. The server run stalled in Windows sandbox process tests, with database, toolchain and dependency failures also present. The initial Node diagnostic failures were corrected and retested in the focused run. Full figures are not a final baseline.

Registry DNS failed and the offline cache lacked lib0. Vite was unavailable. Browser, Electron, Docker and load validation remain open. See README.md for installation and test commands. Use a disposable Linux development environment for the complete server and Docker runs. Do not use the earlier handoff’s load numbers as measurements for this candidate.
