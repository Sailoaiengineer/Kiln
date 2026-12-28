# Security review: Kiln v3 group 3 (G3-E)

Reviewer: G3-E. Worktree `/home/claude/wt/g3`. Date 2026-12-18.

## Scope

- Whole server: `server/app.js`, `server/index.js`, `server/lib/*`, and every `server/modules/*` (auth, projects, sync, ai, run, chat, scene, github stub).
- Client code that renders untrusted content: `src/main.js` (innerHTML sites), `src/chat/*`, `src/run/preview.js`.
- Owned files changed: `server/app.js`, `server/modules/chat/store.js`, `server/modules/chat/realtime.js`, `server/modules/run/preview.js`, `server/modules/ai/index.js`, and the tests next to them. `src/` was reviewed but needed no change.
- Other owners' files were not edited. Findings there are written up under "For other owners" with exact fixes.

## Method

Read the architecture contracts, then each route and WebSocket handler, then the client sinks. Candidates were kept only when a concrete request sequence or failing test proved them. Each finding below has a regression test (owned code) or a scratch proof (other owners' code). Scratch proofs live outside the repo.

Rules applied: auth bypass, missing role or membership checks (IDOR), topic subscription and push leakage, path traversal, XSS, preview isolation, SSRF, shell or SQL injection, secret leakage, session revocation, CSRF, timing, and resource use by one normal member.

## Findings

| id | severity | where | exploit (proof) | status |
| --- | --- | --- | --- | --- |
| F-01 | Medium | `server/modules/ai/index.js` (chat pre-check) | A grantee with a $0.50 cap sends 330k CJK characters to opus. The pre-check estimated tokens as chars/3.5 (about 94k tokens, $0.40, under the cap), and the provider billed 330k input tokens ($1.32). The request was accepted and spend went over the cap, against the README promise that Kiln refuses before the provider if the cap would be exceeded. Test: `ai.test.js` "a non-English prompt cannot overspend". Before fix: 200. | Fixed. Estimate is now UTF-8 bytes plus a 4096-token template allowance (a token is at least one byte). |
| F-02 | Medium | `server/modules/chat/store.js` `addMember` | Any private-channel member (even a Viewer) adds any project member with `POST /api/chat/channels/:id/members`. The creator's intent (who may read the channel) was not enforced. Test: `store.test.js` "private channel membership". Before fix: no error. | Fixed. Only the creator or a project Admin+ adds members, matching the existing rule for editing channels. |
| F-03 | Medium | `server/modules/chat/store.js` ACCESS, `realtime.js` `revoke` | A member removed from the project keeps reading and writing their DMs with project mates, and keeps receiving live DM pushes. DM access checked only "is a participant". Tests: `store.test.js` "a DM needs a shared project right now", `realtime.test.js` "removed member stops receiving live DM pushes". Before fix: the DM send succeeded. | Fixed. A DM needs a shared project with the other participant right now (a self-note needs none). Revoke also unsubscribes the affected DMs. Side effect: both sides lose a DM when they no longer share a project, and the history returns if they share one again. |
| F-04 | Medium | `server/app.js` (socket layer) | Logout and password change revoke the session, but its open `/ws` and `/yjs` sockets stay connected. A stolen session keeps receiving all project traffic and can keep editing as an Editor. Test: `test/app-security.test.js` (logout on /ws, logout on /yjs, password change ends the other session's socket). Before fix: "socket stayed open". | Fixed. `app.js` tracks every upgraded socket with its session hash and destroys sockets whose session is gone, checked every 5 s (`sessionSweepMs` overrides it for tests). Works for /ws and /yjs without touching the hub or sync code. |
| F-05 | Medium | `server/modules/run/preview.js` | A preview capability (valid for one hour) keeps serving project files after the user logs out or changes their password. Test: `preview.test.js` "a logged-out or password-changed session loses its preview capabilities". Before fix: 200. | Fixed. Each capability stores its session hash; serving checks that the session still exists. |
| F-06 | Low | `server/modules/run/preview.js` | `POST /api/preview/:id` had no limit, so one member in a loop could create unbounded live capabilities (held in memory for an hour). Test: "capability minting is limited to 30 per user per minute". Before fix: 200 for every call. | Fixed (30 per user per minute). The global HTTP write limit added by G3-C (240 per minute) also applies. |
| F-07 | Low | `server/modules/chat/store.js` `addMessage` | Message sending had no per-user limit at the store level, so bursts of 8 KB messages from one member grew the database and fan-out without bound. Test: `store.test.js` "sending is limited to 30 messages per user per 10 seconds". Before fix: no error. | Fixed (30 per user per 10 s). Covers REST and WebSocket because both call `addMessage`. Per-socket limits from G3-B and the 240 per minute HTTP write limit from G3-C remain. |
| F-08 | Low | `server/app.js` static SPA | The app could be framed by any site (clickjacking). Storage partitioning limits the damage in current browsers. Test: `test/app-security.test.js` checks `frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN` on the HTML response. | Fixed (headers on the SPA HTML only; previews are unchanged). |
| F-09 | High | `server/modules/auth/oauth.js` `callback`, `server/modules/auth/index.js` `findOrCreateUser` | Signup never verifies email. A stranger registers `victim@corp.test` with their own password. When the victim later signs in with GitHub (verified email), `findOrCreateUser` links them into the stranger's account and issues a session. The stranger knows the password and keeps access to everything the victim does there. Proof: scratch test H-A (logged in as the attacker-made user id). | **Handed off to G3-C.** Exact fix in "For other owners". |
| F-10 | Medium | `server/modules/sync/index.js` `receive` | An Editor writes a Yjs key such as `../evil.txt` into `files`. `getProjectFiles` returns it, and the sandbox refuses the whole project for every member ("file path has an empty, '.' or '..' segment"), so Run stops working for the project. Proof: scratch test H-B (key stored, sandbox throws). | **Handed off to G3-B.** Exact fix in "For other owners". |
| F-11 | Medium | `server/modules/sync/index.js` `receive` | No size cap on a project document. One Editor added 4.5 MB in three frames, and the server kept it all in memory and in SQLite. Repeated edits grow it without limit. Proof: scratch test H-C. G3-B's per-connection frame rate (100 per second) bounds the rate, not the size. | **Handed off to G3-B.** Exact fix in "For other owners". |
| F-12 | Low | `server/app.js` `tokenOf`, `src/scene/assets.js:29` | The session token travels in URLs: every REST route accepts `?token=`, and the 3D asset loader puts the token in every asset URL. These URLs can land in proxy and access logs. No CSRF impact, because auth is bearer-only. | Residual, handed off (see "Residual risks"). |
| F-13 | Low | `server/modules/auth/index.js` | Signup returns 409 for an existing email (account enumeration). Signup has no rate limit, so each call costs a scrypt hash. Login's limiter keys on `remoteAddress` only when `KILN_TRUST_PROXY` is off; behind a proxy, one address is shared by every client. | Residual, handed off to G3-C. |
| F-14 | Low | `server/modules/projects/index.js`, `server/modules/scene/index.js` | Any signed-in user can create unlimited projects, and each project allows 200 MB of assets. Disk use is not bounded per user. | Residual, handed off to G3-C. |

## Things checked and found sound

- **Chat rendering (`src/chat/format.js`, `messages.js`, `sidebar.js`, `composer.js`, `thread.js`):** every user string passes `esc()` before innerHTML. Fence languages are limited to `[\w+-]`. Links are `https?://` only and sit in quoted, escaped attributes. Mentions are escaped. Avatar colours are validated as `#RRGGBB` on the server.
- **Main shell (`src/main.js`):** all innerHTML sites reviewed (file tree, tabs, outline, asset tiles, search results, notifications, dialogs, toasts, members). Names, paths and messages are escaped. The AI thread renders via `aiThreadHtml`, and `src/ai/` (markdown) is not yet in this worktree, so it needs review when group 4 lands.
- **Preview iframe (`src/run/preview.js`):** sandbox is `allow-scripts allow-forms allow-modals` with no `allow-same-origin`. The console hook is accepted only from `e.source === frame.contentWindow`, and forwarded text is escaped. Preview responses carry CSP `sandbox` (opaque origin, so no Kiln storage access), `nosniff`, `no-referrer` and `no-store`.
- **Preview serving (`preview.js`):** only the Yjs map is read, never the filesystem. `..` segments are rejected after decoding (`%2e%2e`, `%5c`). Unknown and expired capabilities return one generic page.
- **Static serving (`app.js`):** `normalize` plus a `distDir` prefix check. Traversal with `..%2f`, `%2e%2e` and `..%5c` is covered by the new test.
- **WebSocket upgrade:** authentication happens before the upgrade (401 otherwise). Bearer tokens are not cookies, so there is no CSRF surface.
- **Sessions and passwords:** tokens are stored as SHA-256 hashes. Login runs a dummy scrypt on unknown emails. Password change keeps only the current session. Logout revokes. Expiry is enforced on every lookup.
- **OAuth flow:** state is single use, expires after 10 minutes, and must match a cookie set on the same browser. The session token returns in the URL fragment, so it never reaches the server or Referer.
- **Roles and membership:** `requireRole` returns 404 for non-members and 403 for low roles. Owner is not demotable. Only the Owner grants or removes Admin. Invite accept counts uses inside a transaction. Removing a member or leaving revokes every open invite link in the same transaction as the delete. Sync checks membership on connect and re-reads the role on every frame. Viewer updates are dropped, never applied or relayed. Removing a member closes their sockets and presence.
- **Scene (`modules/scene`):** asset ids are random and never built from user input. GLB headers are validated. `Content-Disposition` is ASCII-only and quote-safe, and `nosniff` is set. Uploads, renames and deletes check the uploader or Admin rules. Scene import validates every object against the schema and asset ownership.
- **AI (`modules/ai`):** keys are AES-256-GCM encrypted and never returned (only a masked hint). Consumer subscription logins are refused. Provider URLs are fixed, so there is no SSRF. Provider errors never echo the key. The cap reservation is written before the provider call.
- **Injection:** every SQL statement uses `?` parameters. Interpolated SQL fragments are constants. All child processes use argv arrays (`execFile`/`spawn`), with no shell. The dev terminal is a virtual shell over project files, not a host shell.
- **Secrets in logs and responses:** provider bodies, keys, tokens and OAuth responses are not logged. Error responses on 500 are generic.
- **Input limits:** JSON body 1 MB, WebSocket frames 2 MB (1 MB on /ws in G3-B's change), chat bodies 8000 characters, assets 20 MB, channel topics 250, scene arrays 2000.

## Residual risks (not fixed here)

1. **Session token in URLs (F-12).** Every HTTP route accepts `?token=`, and `src/scene/assets.js` puts the session token into asset URLs. A proxy or access log that records URLs stores live session tokens. Fix: make the asset loader use a short-lived per-asset capability, the same way previews do (`src/scene` is not in this review's scope).
2. **Preview link is a bearer credential for an hour.** Anyone who has the URL can read the project while the member's session lasts. The link itself carries no user binding.
3. **Project and asset storage is unbounded per user (F-14).** Many projects, each with a 200 MB asset quota, can fill the disk.
4. **Signup costs (F-13).** Signup has no limit and each call runs scrypt. Behind a proxy without `KILN_TRUST_PROXY`, the login limiter is shared by all clients.
5. **Channel count per project is uncapped.** The global write limit (240 per minute) bounds how fast, not how many.
6. **Live-socket revocation is up to 5 s late (F-04).** This is a deliberate trade for not touching the hub and sync code. Lower `sessionSweepMs` in `app.js` if tighter bounds are needed.
7. **DM history disappears for both sides when they stop sharing a project (F-03).** This is a product choice; the history returns if they share a project again.
8. **Email is not verified at signup.** This is the root cause of F-09. Until verification exists, the OAuth fix in "For other owners" is the only protection.
9. **Yjs `scene:` documents accept arbitrary objects from Editors** (validation runs only on REST import). The scene's `assetId` checks happen in the client. Data stays inside the project, so impact is limited to integrity.
10. **Hub-level and per-socket rate limits** (G3-B) and **HTTP writes limit** (G3-C) are not yet proven under load in this review.

## For other owners

Each fix below was proven with the scratch test named. Apply the fix, then the regression check named.

### F-09 (High): OAuth links into a password account a stranger created (G3-C)

Files: `server/modules/auth/index.js`, `server/modules/auth/oauth.js`. Proof: scratch test H-A.

Replace `findOrCreateUser` in `auth/index.js`:

```js
const findOrCreateUser = ({ email, name }) => {
  const row = db.prepare(`SELECT ${USER_COLS}, password_hash FROM users WHERE email = ?`).get(email);
  if (!row) return insertUser({ email, name, passwordHash: null });
  // Signup never verifies email, so a password account with this address may belong to someone else.
  return row.password_hash ? null : row;
};
```

In `oauth.js` callback, replace the line `const user = findOrCreateUser({ email, name: String(profile.name || email.split('@')[0]).slice(0, 80) });` with:

```js
const user = findOrCreateUser({ email, name: String(profile.name || email.split('@')[0]).slice(0, 80) });
if (!user) return fail('email_in_use');
```

Update `auth.test.js` test "GitHub callback links to an existing account with the same verified email" to create the existing account through OAuth (or with `password_hash` null). Add a test that a password account is not linked and gets `auth-error=email_in_use`. Long term: verify email at signup.

### F-10 (Medium): Editor-written file paths that the sandbox refuses (G3-B)

File: `server/modules/sync/index.js`. Proof: scratch test H-B.

In `receive`, replace the `if (role !== 'Viewer') Y.applyUpdate(room.doc, decoding.readVarUint8Array(dec), conn);` line with:

```js
if (role !== 'Viewer') {
  Y.applyUpdate(room.doc, decoding.readVarUint8Array(dec), conn);
  dropInvalidPaths(room.doc);
}
```

Add next to `receive`:

```js
// Editors' updates can add any key to `files`; remove keys that the run sandbox would refuse, so one key cannot block Run.
function dropInvalidPaths(doc) {
  const files = doc.getMap('files');
  const bad = [...files.keys()].filter((p) => { try { checkPath(p); return false; } catch { return true; } });
  if (bad.length) doc.transact(() => { for (const p of bad) files.delete(p); }, 'server');
}
```

### F-11 (Medium): no size cap on a project document (G3-B)

File: `server/modules/sync/index.js`. Proof: scratch test H-C.

Add near the constants: `const MAX_DOC_TEXT = 50 * 1024 * 1024; // characters of current file text per project`.

Add a helper:

```js
const docText = (doc) => { let n = 0; for (const v of doc.getMap('files').values()) if (v instanceof Y.Text) n += v.length; return n; };
```

In `receive`, read the update before applying it and refuse it when it would exceed the cap:

```js
if (role !== 'Viewer') {
  const update = decoding.readVarUint8Array(dec);
  if (docText(room.doc) + update.byteLength > MAX_DOC_TEXT) return conn.ws.close(1009, 'Project is over its size limit');
  Y.applyUpdate(room.doc, update, conn);
  dropInvalidPaths(room.doc); // from F-10
}
```

Test: a viewer-free Editor pushes 1.5 MB updates; the fourth is refused with close code 1009 and the stored text stays under the cap. Scene docs need the same treatment (object count and string sizes) if Editors may write them directly.

### F-04 follow-up (G3-B, optional)

The 5 s socket sweep in `app.js` already covers /yjs. If sync gets immediate revocation, call `ctx.services.sync.disconnectUser` from `auth` on logout and password change (`auth/index.js` logout and `POST /api/auth/password`), passing the user id and every project id they belong to.

## Test runs

Owned and neighbouring suites (after all changes above):

```
cd server && node --no-warnings=ExperimentalWarning --test --test-concurrency=1 \
  modules/chat/*.test.js modules/scene/scene.test.js modules/run/preview.test.js \
  modules/ai/ai.test.js test/app-security.test.js test/core.test.js \
  modules/auth/auth.test.js modules/projects/projects.test.js modules/sync/sync.test.js lib/ratelimit.test.js
# tests 156, pass 156, fail 0 (two sync tests from G3-B's in-progress work failed once in a combined run and passed on three re-runs)
node --no-warnings=ExperimentalWarning --test --test-concurrency=1 test/scene-e2e.test.js
# tests 2, pass 2, fail 0
```

No `src/` tests were touched. The full `npm test` (including run tests, which compile programs) was not run here.
