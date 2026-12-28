# Load tests

Two tests live in `server/test/load/`. Neither is part of `npm test`.

## Scale test: thousands of people across many projects (2026-12-28)

`npm run test:scale` (in `server/`) answers a different question from the 50-member test below: how many people can be online at
once on one Kiln server. The server runs in its own process on a database file; three client processes play the users.

```sh
cd server
npm run test:scale -- --users 5000 --active 0.5 --typers 0.1 --logins-per-sec 20   # normal use
npm run test:scale -- --users 3500                                                  # heavy use: everyone active
KILN_SCALE_PROF=/tmp/prof npm run test:scale -- --users 5000                        # also write a CPU profile of the server
```

Each user has `/ws` (subscribed to their project channel) and their project's Yjs document with awareness, in projects of
10 (`--per-project`). An active user moves their cursor once a second and posts in chat every 2 minutes; a typer also types
2 keys a second; everyone calls `GET /api/auth/me` every 30 s. `--logins-per-sec` adds password logins. Budgets: typing and chat
p95 150 ms, HTTP p95 250 ms, logins p95 1 s, 99% of deliveries, no failed connections.

### Why these numbers

100,000 sign-ups is not 100,000 people online. Tools like Kiln usually see 2 to 5% of their accounts online at the busiest
hour, so the plan is **5,000 online at once**, with 7,500 and 9,000 tried as headroom. "Normal use" means half of the people
online are active and 10% are typing; "heavy use" means everyone is active and 20% are typing.

### Results (this machine: 4 vCPUs, 16 GB, Node 22; clients share the machine)

| run | typing p95 | chat p95 | HTTP p95 | login p95 | server CPU (1 core = 100) | result |
|---|---|---|---|---|---|---|
| 5,000 online, normal use, 20 logins/s | 47 ms | 41 ms | 37 ms | 109 ms | avg 151% (scrypt threads included) | PASS |
| 3,500 online, heavy use | 54 to 138 ms | 64 to 110 ms | 43 to 205 ms | | 90 to 98% | PASS, near the limit |
| 5,000 online, heavy use | 154 to 328 ms | 0.3 to 2.4 s | 0.3 to 1.7 s | | 100% | FAIL: one core is full |
| 7,500 online, normal use, 20 logins/s | 288 ms | 6.9 s | 5.7 s | 1.8 s | 100% main thread | FAIL |
| 9,000 online, normal use | | | 10.6 s | 53 failed | | FAIL (also near this machine's 20,000 open-file limit) |

Ranges are separate runs; near the limit runs differ a lot.

### What breaks first

1. **One CPU core.** The server is one Node process. Relaying typing and cursors (a WebSocket write per receiver per change)
   fills one core at about 3,500 people in heavy use and between 5,000 and 7,500 in normal use. When it is full, everything
   waits behind it: web requests went from milliseconds to seconds. Profiles show the time in `writev` (one system call per
   frame) and Yjs/awareness work, not in SQLite.
2. **Running code.** Each Run or terminal is a container with one CPU. Before this round there was no limit for the whole
   server, so a few hundred people pressing Run at once would start a few hundred containers on the same machine.
3. **Verification mail.** Resend accepts 2 requests a second by default; a burst of sign-ups lost mails.
4. **Reel compiles** shared one worker, so one slow page held up everyone's.
5. **Open files.** Each person online holds 2 to 3 sockets; the server needs an open-file limit well above that.

### What changed (branch `claude/kiln-scale-100k`)

- Sync: the member's role is cached on the socket (re-read every 5 s, and at once on any role change through
  `services.sync.roleChanged`), sockets are indexed by user (joining no longer scans every socket), a frame is handled without
  a promise once the room is loaded, and frames to one socket in one event-loop turn leave in one write. One timer flushes
  every room's awareness. Measured gain: about 5 to 10% less CPU at the same load; the 100-member test below got faster
  (scene p95 8 ms, awareness p95 61 ms at 100 members).
- Session sweep: one query for all live sessions instead of one per socket. Statements on the request path are cached.
- `KILN_MAX_RUNS` (2 per CPU) and `KILN_MAX_TERMINALS` (8 per CPU): over the cap, Run and Terminal answer 503 "try again in a minute".
- Reel pages compile in up to 4 workers (CPUs minus one).
- Mail leaves at `KILN_MAIL_PER_SEC` (2) and a 429 is tried again.
- IPv6 clients count by their /64 for per-IP limits; login failures count per account and address.
- Docker: `UV_THREADPOOL_SIZE=16`, open files 65,536.

### What this does not prove

- Clients and server share 4 vCPUs and talk over loopback, where each write also costs the receiving side's work. A real
  server with its own CPU will do somewhat better; how much is not measured.
- No real browsers, no real network, no TLS, no reverse proxy. Runs and terminals (containers) were not part of the load.
- Each run lasted 40 to 60 s; slow memory growth over hours was not tested.

### Going past about 5,000 online

One process cannot use more than one core for the live relay. The next step is several Kiln processes, each owning some
projects (the proxy routes `/yjs/project:<id>` by project), with a shared message bus (for example Redis) for chat and
notifications, and Postgres instead of SQLite once there is more than one machine. That is a larger change and was not made.

# Load test: 50 members on one project

Scope: the group 3 target (50 members per project, 50 concurrent sockets editing one file, chatting and moving objects in the 3D scene, p95 server fan-out under 150 ms on this machine). The test lives in `server/test/load/` and is not part of `npm test`.

## Headline: state C (current tree, 50 and 100 members)

All numbers below are from the current tree (state C, defined under "Machine and code state"). Latency is send-to-receipt in ms at every other client. Each cell is the median of the runs, with the range in brackets.

**50 members (target): 3 runs, all PASS.** Load average before the runs 0.1 to 0.6 (quiet machine).

| scenario | sent | latency samples | p50 ms | p95 ms | p99 ms | max ms | deliveries/s | MB to clients | RSS max MB | loop p99 ms | CPU % (1 core = 100) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| join (time to ready, per client) | 50 clients | 50 | 174 [165–187] | 262 [246–274] | 266 [251–279] | 266 [251–279] | n/a | 0.33 | 91 | 17 [14–19] | 147 |
| typing (10 editors, 5/s) | 1,000 keystrokes | 49,000 | 2.5 [2.2–2.5] | 5.1 [4.8–5.5] | 6.7 [6.4–7.4] | 10.9 [9.3–15.4] | 2,447 | 2.25 | 132 | 12 [12–13] | 22 |
| chat (20 posters, 1/s, REST) | 400 messages | 19,600 | 3.5 [3.5–3.6] | 5.8 [5.3–6.1] | 8.2 [8.2–8.2] | 10.4 [10.2–11.2] | 1,000 | 6.6 | 149 | 12 [11–12] | 12 |
| scene (10 draggers, 20 Hz) | 2,000 frames | 98,000 | 4.0 [3.8–4.9] | 10.7 [9.1–11.1] | 13.4 [11.9–13.6] | 20.6 [18.7–26.0] | 9,766 | 8.2 | 195 | 17 [15–17] | 80 |
| awareness (50 clients, 10 Hz, coalesced) | 4,999 updates | 244,951 arrivals | 32.5 [31.6–33.3] | 55.3 [54.3–56.5] | 59.5 [58.0–60.8] | 69.2 [67.0–70.4] | 24,342 (arrivals) | 33.0 | 212 | 16 [16–18] | 23 |

Awareness latency includes the server's 50 ms coalescing window (see bottleneck 1). Its frames fell from about 24,600/s (state A) to about 890/s, and its CPU share fell with them.

**100 members (headroom): 2 runs, both PASS.** Load average before the runs 0.3 to 0.5.

| scenario | p50 ms | p95 ms | p99 ms | deliveries/s | sent vs target | result |
|---|---|---|---|---|---|---|
| join (all ready) | 386–444 | 607–720 | 620–735 | n/a | n/a | no budget; all ready 623–738 ms |
| typing (10 editors) | 4.3–4.7 | 9.2–12.0 | 12.8–16.6 | 4,940 | 100% | pass ×2 |
| chat (20 posters) | 4.4–4.8 | 7.3–10.2 | 9.3–16.7 | 2,000 | 100% | pass ×2 |
| scene (10 draggers) | 13–61 | 76–127 | 89–163 | 19,700 | 100% (one run 90%) | pass ×2; **closest to budget** |
| awareness (100 clients, 10 Hz, coalesced) | 45–55 | 78–97 | 90–184 | 91,700–97,700 (arrivals) | 100% | pass ×2 |

At 100 members the scene scenario is the one nearest the 150 ms budget: its p95 reached 127 ms in one run. The awareness run in the same set had an event-loop max near 400 ms. Scene passes both runs, but the margin is small and noisy (see bottleneck 3).

## How to run

```sh
cd server
npm run test:load                                   # 50 members, plan durations
npm run test:load -- --users 100                    # headroom run
npm run test:load -- --scenario chat --seconds 5    # one scenario, shorter
```

Flags:
- `--users N` (default 50, at least 2). Roles: 1 Owner, about 8% Admins (4 of 50), about 10% Viewers (5 of 50), the rest Editors (40 of 50).
- `--seconds S` overrides the timed scenarios. Defaults: typing 20 s, chat 20 s, scene 10 s, awareness 10 s (the plan gives no awareness duration; 10 s is my choice).
- `--scenario join|typing|chat|scene|awareness|all` (default `all`). The join storm always runs first, because it builds the connected clients the other scenarios use.

Output: a table on stdout, one line per failed assertion, and a JSON result written to `os.tmpdir()` (its path is printed). Exit code 0 when every assertion passes and every latency scenario has p95 at or below 150 ms; 1 otherwise.

## What it does

1. Boots the server in process (`test/helpers.js` `boot()`, `:memory:` DB, temp data dir), creates N users and one project with all of them as members, one channel `#load`, a text file for the typing scenario, and 10 scene objects.
2. Connects N real clients at once. Each client has three WebSockets: `/ws` (subscribed to `#load` with `chat.subscribe`), the `project:<id>` Yjs doc and the `scene:<id>` Yjs doc. Each Yjs doc carries awareness. The clients use `test/yclient.js`, the y-websocket client the existing scene test uses.
3. Runs the scenarios on those clients:
   - **typing**: 10 Editors insert into the same `Y.Text` at 5 keystrokes/s each for 20 s. Each keystroke is a stamped marker `<editor:seq:sentAtMs>` inserted at a marker boundary, so concurrent inserts never split a marker.
   - **chat**: 20 members post 1 message/s each for 20 s through REST `POST /api/chat/channels/:id/messages`. All 50 are subscribed over `/ws`. The body is JSON carrying `performance.now()`.
   - **scene**: 10 Editors each drag their own object at 20 Hz for 10 s. Each frame sets `position` and stamps `name` (`load <k>.<n> @<sentAtMs>`) in one Yjs transaction.
   - **awareness**: all 50 (or N) clients publish a cursor (`setLocalStateField`) at 10 Hz for 10 s. The server coalesces cursor changes per room every 50 ms, so intermediate positions can be merged away by design. Only the final state is asserted for this scenario; latency is measured on the updates that do arrive.
   - **join**: all clients open all three sockets in the same tick. Time to ready is when `/ws` is subscribed and both Yjs docs have synced.
4. Latency is `performance.now()` at receipt minus the stamp in the payload, recorded at every receiver except the sender. Each scenario waits up to 10 s after its send window for deliveries to drain.
5. Assertions per scenario:
   - typing, chat, scene: every receiver got every message or frame (exact counts; duplicates fail);
   - awareness: every client ends with every other client's last sequence number (final state, not delivery count);
   - all client documents and the server document are identical at the end (typing text; scene object name and position);
   - typing: the server text holds exactly the sent keystrokes, all unique;
   - the generator sent at least 90% of its target rate, so a run that does not apply the load cannot pass;
   - latency scenarios: p95 at or below 150 ms, and at least one delivery measured.

Method notes that matter when reading the numbers:
- Everything runs in one Node process: server, clients and harness share one event loop. Latency includes the clients' own decode and apply time, and RSS and CPU include the clients. Both overstate what a server alone would show. Neither says how a browser on another machine behaves.
- Bytes are what the server wrote to the clients: the byte count of every WebSocket message the harness received.
- Event-loop delay is `perf_hooks.monitorEventLoopDelay` with 10 ms resolution, reset per scenario.
- Checked by hand: a sabotaged client (its sockets stop applying messages) makes typing and chat fail with the missed counts, and makes awareness fail on final state. Both are run after the assertion changes.

## Machine and code state

- Machine: 4 vCPUs (`nproc` = 4), Intel Xeon 2.80 GHz, 16,087 MB RAM (`free -m`), Linux 6.18.44-fc-v2836, Node v22.23.5.
- Shared machine: the other group 3 agents were working in the same tree. Load averages are noted with each table; state C ran on a quiet machine (0.1 to 0.6), state B at 0.8 to 2.0, state A at 3 to 5 (100-member state A at 9).
- Worktree `g3`, base commit `dddb80f`, with uncommitted changes from other agents. Three states were measured, with the four files that matter most:
  - **State C (current, headline)**: `server/lib/ws.js` `979dc6a4…`, `server/modules/sync/index.js` `923b1111…`, `server/modules/chat/store.js` `f42f2e48…`, `server/lib/db.js` `389ad998…`. Awareness coalescing (50 ms per room), prepared statements in chat, cached roles in sync.
  - **State B**: sync `55653ffa…`, chat store `418dedc1…`; ws and db as in C. Per-socket frame rate limit and bounded send buffers, no awareness coalescing.
  - **State A**: sync `2f75b118…`, chat store `418dedc1…`. Before any of G3-B's changes.

## History

These were measured earlier on the states named above. They are kept for comparison; the headline is state C.

**State B, 50 members, 3 runs, all PASS (load 0.8 to 2.0).** Median [range]. Typing p95 5.3 [4.0–7.2]; chat p95 15.8 [13.1–18.5], p50 9.7; scene p95 7.1 [6.9–7.7]; awareness p95 5.0 [4.4–5.1], exact counts asserted (5,000 updates, 245,000 deliveries). Join all ready 402–599 ms.

**State A, 50 members, 3 runs, all PASS (load 3 to 5).** Typing p95 10.3 [6.0–12.6]; chat p95 38.8 [25.8–73.6]; scene p95 41.0 [9.5–78.4]; awareness p95 9.9 [7.0–33.1]. Join all ready 394–688 ms.

**State B, 100 members, 2 runs: awareness FAIL ×2.** p95 261–307 ms, send rate 61–71% of 10 Hz. Other scenarios passed.

**State A, 100 members, 2 runs: awareness FAIL ×2.** p95 225–269 ms, send rate 67–74%.

**Chat post cost against project size** (REST, sequential, 120 posts, no mentions, p50 / p95):

| project members | state A | state C |
|---|---|---|
| 10 | 2.7 / 10.4 and 2.2 / 6.9 (two runs) | 1.4 / 3.9 and 1.2 / 2.0 |
| 50 | 6.4 / 12.2 | 0.95 / 1.5 |

## Bottlenecks observed

Ranked by impact on the current tree. Evidence is the runs above and CPU profiles (`node --cpu-prof`, attributed by code path). Percentages are shares of all samples, including idle time.

1. **Awareness relay: fixed by coalescing, at the price of a 50 ms latency floor.** In state A the relay was the first budget break at 100 members: `Socket._writev` (one `writev` per recipient per update) was 38% of samples, and the 100-member awareness scenario missed p95 in both states. In state C the same scenario passes at 100 members (p95 78–97 ms, send rate 100%) and the server relay is 6.3% of samples (`sendBounded` → `writev` 6.1%). The cost is latency: awareness p50 is now about 32 ms at 50 members and 45 to 55 ms at 100, close to the 50 ms flush window. That is by design, but it means awareness latency is now set by the window, not by load.

2. **Chat cost per message: fixed.** In state A the mention scan (`canAccess` with a fresh `db.prepare` per member, plus regex compiles) was 5.6% of samples in the 50-member profile, and a post cost 6.4 ms in a 50-member project versus 2.7 ms in a 10-member one. In state C statements are prepared once and the scan is skipped when the body has no `@`: a post costs about 1 ms at 10 and at 50 members. Chat p95 at 50 members went from 39 ms (state A) to 6 ms (state C). The machine was also quieter for state C, so this is not a clean code-only comparison.

3. **Scene at 100 members is the margin to watch.** At 100 members the server is not the limit: in the state C profile the server's Yjs relay is 6.3% of samples and chat 1.2%, while the in-process clients applying every update (`applyUpdate` and `readSyncMessage`) take about 20%, and idle about 70%. Each scene frame is applied once per receiver, so 10 draggers at 20 Hz are about 20,000 applies/s on the one shared loop. Scene p95 ranged 76 to 127 ms across two runs, and its event-loop p99 54 to 98 ms. The cause is the in-process design, not the server, but the margin under 150 ms is not large. A separate client process would confirm it.

4. **Join storm.** At 50 clients all are ready in 251–279 ms (state C); at 100, 623–738 ms. There is no budget for it in the plan. Per-socket work (TCP connect, WebSocket upgrade with session lookup, role lookup, `chat.subscribe`, Yjs sync step 1 and 2 for two documents) is spread across the path with no single hotspot.

5. **Memory.** RSS grows from about 91 MB after the join to about 195 to 212 MB after the 50-member scenarios, and to about 385 to 425 MB at 100 members. That includes the in-process clients and their Yjs docs. GC is a few percent of samples. RSS rises during each run; I did not test long-lived growth.

6. **The server is not the bottleneck at 50 members** in any state. In state C at 100 members the server's share of samples is roughly 8% (relay 6.3%, chat 1.2%, other under 1%); the rest is the harness clients (about 20%) and idle (about 70%).

Harness fix made during this work, so the numbers are honest: the first version computed `Y.Text` `event.delta` per receiver, which walks the whole text. That was 13% of all CPU in the 50-member run and made typing p95 about 69 ms. The observer now reads the marker from the update bytes. The first smoke run also showed that random insert positions split markers (105 keystrokes sent, 54 found by the regex), so the assertion would have failed a correct server. Inserts now happen only at marker boundaries.

## Open issues

- The machine is shared with other agents, so run-to-run spread is real (see the ranges). The state C runs were on a quiet machine; a loaded machine will look worse.
- Clients share the server's process and event loop. A separate client process or machine would give cleaner server-only numbers and would test the scene margin properly. The plan asks for in-process clients, so I kept them.
- Awareness counts are not asserted: coalescing merges intermediate cursor positions by design. Convergence and latency of arriving updates are asserted instead. Arrivals were 990,000 and 930,006 in the two 100-member runs, so some intermediate updates were merged.
- Awareness latency now includes the 50 ms coalescing window. That is the trade-off for the throughput gain; the awareness budget is met with it, but the floor is set by the window.
- Typing inserts only at marker boundaries, so mid-marker conflicts are not exercised. Convergence is still checked on the full text.
- The scene scenario stamps the timestamp into the object's `name` on every frame (the only free-form string on an object), so each frame carries a few more bytes than a pure position update.
- Awareness duration (10 s) is my choice; the plan gave none.
- The chat send limiter (30 messages per user per 10 s, `chat/store.js`) is in place. The scenario posts at 1/s, well under it. If the limit changes, the chat scenario will show REST failures.
- The join storm has no budget in the plan; it is reported, not asserted.
