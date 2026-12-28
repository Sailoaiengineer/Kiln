# Deploying Kiln

This is the production setup: the Kiln server in one container, user code in per-run containers started through the
host's Docker daemon, and an HTTPS reverse proxy in front. Verified on a Linux host with Docker Engine 29.9 (cgroup v1).
cgroup v2, rootless Docker and gVisor are **not** tested yet (see [Known limits](#known-limits)).

## What runs where

| Piece | Where | Started by |
| --- | --- | --- |
| Kiln server (API, WebSocket, web app) | container `kiln`, port 8787 on 127.0.0.1 | `docker compose up` |
| Reverse proxy with TLS | your host (Caddy or nginx, below) | you |
| Run containers (one per run step) | the host daemon | Kiln, through the mounted socket |
| Terminal containers (one per terminal) | the host daemon | Kiln |
| Language images | the host daemon's image store | `scripts/pull-images.sh` |
| Data: `kiln.db`, uploaded 3D assets, run workspaces | `/var/lib/kiln` on the host | the server |

## Before you start

1. **Docker Engine** on a Linux host, with the Compose plugin.
2. **Data directory.** The compose file binds the named volume `kiln-data` to `/var/lib/kiln` on the host, and the same
   path is used inside the server container. That is what lets the server give the daemon a workdir path that exists on
   the host. Create it owned by uid 1000 (the `node` user the server runs as):
   ```sh
   sudo mkdir -p /var/lib/kiln && sudo chown 1000:1000 /var/lib/kiln
   ```
   Do not change the path on one side only. `KILN_DATA` must stay `/var/lib/kiln` inside the container.
3. **Docker group id**, so the non-root server can use the socket:
   ```sh
   export DOCKER_GID=$(getent group docker | cut -d: -f3)
   ```
4. **Language images** (about 32 GB on disk in total, uncompressed; haskell, swift, ocaml, gcc and julia are the largest).
   Kiln never pulls at run time, so a language whose image is missing shows as unavailable:
   ```sh
   scripts/pull-images.sh
   ```
   The list lives in the script and `docker.test.js` checks it against `server/modules/run/languages.js`.
   Most images are Docker Official Images (`library/*`) or published by the language project or Microsoft. Four are
   community images, pinned to a tag: `danysk/kotlin` (Kotlin), `nickblah/lua` (Lua), `kassany/alpine-ziglang` (Zig) and
   `babashka/babashka` (Clojure, run by babashka rather than the JVM; see the table below).

### The Docker socket is root on the host

The compose file mounts `/var/run/docker.sock` into the Kiln container. Kiln needs it to start one container per run and
per terminal. **Anything that can use that socket can start a privileged container and take over the host.** That
includes a bug in the Kiln server and any escape from a run container. Run containers are hardened (see
[Isolation](#isolation-of-run-containers)), but the socket is the trust boundary you accept by using the docker sandbox.

Options, from most to least isolated:

1. **A separate runner host.** Run the Docker daemon on a machine that holds nothing but Kiln runs, and reach it over a
   private network. Kiln's Engine client only speaks a unix socket today, so this needs a local socket proxy that
   forwards `/var/run/docker.sock` to the runner host. Not tested here.
2. **Rootless Docker** on a machine dedicated to Kiln. The daemon runs as an unprivileged user, so an escape gets that
   user, not root. Point the socket mount in `docker-compose.yml` at that user's socket. Not tested here.
3. **A stronger runtime for run containers.** gVisor (`runsc`) or Sysbox, installed on the daemon. Set
   `KILN_DOCKER_RUNTIME=runsc` (or `sysbox-runc`) in `.env`; Kiln passes it as `--runtime` and installs nothing. Not
   tested here (gVisor is not installed on the test host).

Use the socket only on a host that Kiln owns. Never on a shared machine.

## Configuration

Put these in `.env` next to `docker-compose.yml`. `chmod 600 .env`, and never commit it.

| Variable | Required | What it does |
| --- | --- | --- |
| `KILN_SECRET_KEY` | **yes** | 64 hex characters, e.g. `openssl rand -hex 32`. Encrypts every saved provider API key. The server refuses to start without it. Back it up separately from the database. |
| `KILN_PUBLIC_URL` | **yes** | The public address users open, e.g. `https://kiln.example.com`. Used in invite links, OAuth redirects and email links. |
| `DOCKER_GID` | **yes** | Host docker group id, see step 3 above. |
| `KILN_TRUST_PROXY` | recommended | `1` when exactly one reverse proxy that appends to `X-Forwarded-For` sits in front of Kiln. Without it, rate limits see the proxy's address for every user, so all visitors together get 50 sign-ups an hour. Leave it unset with no proxy. |
| `KILN_DOCKER_RUNTIME` | no | `--runtime` for run containers, e.g. `runsc`. Empty means the daemon's default. |
| `KILN_MAX_MEMBERS` | no | Members per project (default 50). |
| `KILN_OLLAMA_URL` | no | Base URL of a local Ollama server, e.g. `http://192.168.1.20:11434`. Unset turns Ollama off. Only the server reads it, so no member or request can make Kiln fetch another address. Inside Docker, `localhost` is the container itself: use the host's LAN address. |
| `KILN_OLLAMA_MODELS` | no | Comma list of Ollama model names to offer, e.g. `llama3.2,qwen2.5`. Empty asks `<KILN_OLLAMA_URL>/api/tags`, at most once a minute. Ollama usage costs nothing, so the monthly USD cap never stops it; the 20 requests a minute per user limit still applies. |
| `KILN_RATE_IP_PER_MIN`, `KILN_RATE_USER_PER_MIN`, `KILN_RATE_WRITES_PER_MIN` | no | Request limits (600, 600 and 240 per minute by default). |
| `KILN_MAX_RUNS`, `KILN_MAX_TERMINALS` | no | Programs and terminals running at once for everyone together (2 and 8 per CPU by default). One more gets "try again in a minute". |
| `KILN_MAIL_PER_SEC` | no | Mails sent per second at most (default 2, Resend's default limit). Raise it if your Resend plan allows more. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | no | Turn on OAuth sign-in. Step by step: [SIGN-IN-SETUP.md](SIGN-IN-SETUP.md). |
| `KILN_MAIL_TRANSPORT` | no | `resend` (the default in production) or `console`. `console` (the default elsewhere) writes each mail, links included, to the log and sends nothing. Production with `console` logs a warning at startup. |
| `KILN_RESEND_API_KEY` | with `resend` | Resend API key. The server refuses to start with `resend` and no key. |
| `KILN_MAIL_FROM` | with `resend` | Sender, e.g. `Kiln <no-reply@kiln.example.com>`, from a domain verified in Resend. The server refuses to start with `resend` and no sender. |

The container already sets `NODE_ENV=production`, `KILN_SANDBOX=docker`, `KILN_DATA=/var/lib/kiln` and
`KILN_DB=/var/lib/kiln/kiln.db`. Do not change `KILN_SANDBOX` to `process` in production: the process driver has no
filesystem or network isolation.

Example `.env`:

```sh
KILN_SECRET_KEY=<openssl rand -hex 32>
KILN_PUBLIC_URL=https://kiln.example.com
KILN_TRUST_PROXY=1
DOCKER_GID=996
KILN_RESEND_API_KEY=<key from resend.com>
KILN_MAIL_FROM=Kiln <no-reply@kiln.example.com>
```

## Start

```sh
docker compose up -d --build
docker compose ps                       # kiln should show (healthy) after about 15 s
curl -s http://127.0.0.1:8787/api/health   # {"ok":true,...}
docker compose logs kiln | head         # warnings about docker or missing images appear here
```

The server logs a warning at startup when the daemon cannot be reached or when language images are missing, and
`GET /api/run/languages` then reports those languages as `available: false`. Fix the warning and pull the images; no
restart is needed for images, because availability is checked again every few seconds.

Stopping the server (`docker compose stop`, SIGTERM) kills every running program and terminal and waits until their
containers are removed. A server killed without a chance to clean up (power loss, `kill -9`) can leave containers
running; the next start removes the leftovers of this data directory (containers are labelled with it).

## Reverse proxy and HTTPS

Kiln listens on `127.0.0.1:8787` only. Put a proxy in front for TLS, and make sure WebSocket upgrades reach Kiln: the
live editor, terminal, run output and chat all use `/ws` and `/yjs/`, and preview pages use `/preview/`.

**Caddy** (handles WebSocket upgrades and certificates itself):

```
kiln.example.com {
	reverse_proxy 127.0.0.1:8787
}
```

**nginx** (certificate paths are yours to fill in):

```nginx
server {
    listen 443 ssl http2;
    server_name kiln.example.com;
    ssl_certificate     /etc/letsencrypt/live/kiln.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/kiln.example.com/privkey.pem;

    # WebSocket and asset URLs carry the session token, so log the path without the query string.
    # Put this line in the http block: log_format kiln '$remote_addr [$time_local] "$request_method $uri" $status $body_bytes_sent';
    access_log /var/log/nginx/kiln.log kiln;

    client_max_body_size 21m;   # 20 MB 3D assets plus JSON overhead

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 1h;   # idle sockets stay open between edits
    }
}

server {
    listen 80;
    server_name kiln.example.com;
    return 301 https://$host$request_uri;
}
```

Set `KILN_TRUST_PROXY=1` only when this is the single proxy in front of Kiln. Set `KILN_PUBLIC_URL` to the `https://`
address.

## Backups

Back up three things:

1. **The database**, with SQLite's online backup so a live server is safe to copy. Install `sqlite3` on the host, then:
   ```sh
   sudo sqlite3 /var/lib/kiln/kiln.db ".backup '/srv/backups/kiln-$(date +%F).db'"
   ```
   (`VACUUM INTO '/srv/backups/kiln-<date>.db'` is equivalent.) The database runs in WAL mode, so copying the `.db` file
   alone can miss recent writes.
2. **Uploaded assets**: `/var/lib/kiln/assets/`.
3. **The secret key** from `.env`. Without it the saved provider API keys in the database cannot be decrypted. Store it
   apart from the database backups.

Do not back up `/var/lib/kiln/runs/`: those are temporary run workspaces.

To restore: `docker compose stop kiln`, replace `/var/lib/kiln/kiln.db` (and remove `kiln.db-wal` and `kiln.db-shm`),
restore `assets/`, then `docker compose start kiln`. Restore a copy at least once to a scratch directory to prove the
backups work.

## Upgrades

1. Take a database backup (above).
2. Get the new code (`git pull`), then `docker compose up -d --build`. The server applies its database migrations when it
   starts.
3. Check `/api/health` and `docker compose logs kiln`.

Kiln ships no down-migrations. To roll back, restore the backup taken before the upgrade and start the previous image
(keep its tag: `docker tag kiln-server:local kiln-server:previous` before you build).

## Languages and entry files

The entry file is the file the user runs (Run button). Each language's image is in `server/modules/run/languages.js`.

| Language | Image | Entry file |
|---|---|---|
| Python | `python:3.12-slim` | `.py`, run with `python3 -u` |
| JavaScript | `node:22-slim` | `.js`, `.mjs`, `.cjs` |
| TypeScript | `node:22-slim` | `.ts`, `.mts`, run with Node's type stripping |
| Rust | `rust:1-slim` | `.rs`, built with `rustc` |
| C | `gcc:14` | `.c`; compiled together with the project's other `.c` files, except those that define their own `main` when the entry defines one (so `tools/gen.c` with its own `main` runs by itself). A `main` in a comment, string or any `#if` group except an `#else` of `#if 0` does not count; a project with `#define main` keeps every file |
| C++ | `gcc:14` | `.cpp`, `.cc`, `.cxx`; compiled together with the project's other such files (C++20), with the same rule for files that define their own `main` |
| Go | `golang:1.24` | `.go`; with `go.mod` the entry's package is built. Without it the folder's `.go` files are built together, except `package main` files with their own `func main()` when the entry has one |
| Java | `eclipse-temurin:21` | `.java`; the class name is the path under `src/` (or `src/main/java/`) without `.java`, so the package must match the folder |
| Ruby | `ruby:3.3-slim` | `.rb` |
| PHP | `php:8.3-cli` | `.php` |
| Bash | `bash:5` | `.sh`, `.bash` |
| C# | `mcr.microsoft.com/dotnet/sdk:10.0` | one `.cs` file with top-level statements; built offline with `dotnet build`, no NuGet packages |
| F# | `mcr.microsoft.com/dotnet/sdk:10.0` | one `.fsx` script run by `dotnet fsi`. A `.fs` file is not run: fsi does not execute it |
| Kotlin | `danysk/kotlin:2.3.0-jdk22` (community) | `.kt`: every `.kt` file compiled into `main.jar`, then `java -jar`; `.kts`: a script run by `kotlinc -script` |
| Swift | `swift:6.0` | every `.swift` file compiled together with `swiftc`; top-level code in `main.swift` |
| Dart | `dart:3.9` | a file with `main()`, run with `dart run`; no pub packages |
| Lua | `nickblah/lua:5.4.9-alpine3.23` (community) | `.lua`, run with `lua` |
| Perl | `perl:5-slim` | `.pl` |
| R | `r-base:4.5.2` | `.r` (and `.R`), run with `Rscript` |
| Haskell | `haskell:9.12-slim-bookworm` | `.hs` with `main`, compiled with `ghc` |
| Elixir | `elixir:1.19-slim` | `.exs` or `.ex`, run as a script |
| Erlang | `erlang:28-slim` | `.erl` run with `escript`: the file exports `main/1`, which receives the arguments as strings |
| Julia | `julia:1.11` | `.jl` |
| Zig | `kassany/alpine-ziglang:0.16.0` (community) | `.zig` with `pub fn main`, built with `zig build-exe` |
| SQL | `python:3.12-slim` | `.sql`, run by Python's sqlite3 in memory: each statement that returns columns prints a header and tab-separated rows. No stdin |
| Clojure | `babashka/babashka:1.13.232` (community) | `.clj`, run by babashka (`bb`), a native Clojure interpreter. The JVM Clojure tools cannot run offline in the official image, so JVM-only libraries are not available |
| Groovy | `groovy:4-jdk21` | `.groovy` script |
| OCaml | `ocaml/opam:debian-12-ocaml-5.2` | `.ml`, run by the OCaml toplevel (`let () = ...` for top-level effects) |
| Nim | `nimlang/nim:2.2.6` | `.nim`, built with `nim c` |
| Crystal | `crystallang/crystal:1.13` | `.cr`, built with `crystal build` |
| Fortran | `gcc:14` | `.f90`, `.f95`, `.f03`, `.f08`, `.f`, `.for`; one file, built with `gfortran` |
| PowerShell | `mcr.microsoft.com/powershell:lts-7.4-debian-12` | `.ps1`, run with `pwsh -File` |
| Racket | `racket/racket:8.14-full` | `.rkt`, run with `racket` |
| Prolog | `swipl:10.0.0` | `.prolog`; ends with `:- initialization(main, main).` so it exits after `main/0` |
| Reel | none: built into the server | `.reel`, compiled in the server process by the Reel compiler (`server/modules/run/reel`). No toolchain, image or sandbox. Run opens the page in the preview after a compile with no errors (warnings still open it). The runtime the page loads is `server/modules/run/reel/runtime`, rebuilt by `build-runtime.js` from a Reel checkout |
| 3D models | none for `.model.js` and `.model.reel`; the Python sandbox for `.model.py` | `<name>.model.js` runs in the preview frame; `<name>.model.py` runs in the Python image with the `kiln3d` library in the workspace; `<name>.model.reel` compiles in the server like Reel. Each builds a GLB saved to the asset library. See the README, "3D models from code" |

The Problems tab only gets parsed diagnostics for Python, JavaScript, TypeScript, Rust, C, C++, Go, Java, Ruby, PHP, Bash and Reel (the compiler's errors and warnings, with their line).
Compressed `.glb` models (Draco) do not load in Reel pages: a text project cannot hold the decoder files.
The other languages show their compiler and runtime output as it is.

## Limits

Per run (defaults in `server/modules/run/index.js` and `languages.js`):

- CPU: 1 CPU. Memory: 512 MB for the run step of most languages; 1 GB for Node, TypeScript, Java, Go and Kotlin, and for
  every compile step. No swap.
- Time: 10 s per run step; 30 s for the C, C++, Haskell, Zig, Nim and Fortran compiles and 60 s for the Go, Rust, Swift,
  C#, Crystal and Kotlin compiles (a Kotlin script compiles and runs in one step, so it has the 60 s too).
- Output: 1 MB per run (the run is stopped after that).
- Files written: 50 MB per file. Processes: 64. Open files: 1024.
- Network: none. Root filesystem: read-only. `/tmp` is a 64 MB non-executable tmpfs. Linux capabilities: none.
- Workspace: up to 500 files and 5 MB of source per run.

Per user and project:

- 2 concurrent runs per user, 6 per project. 2 open terminals per user.
- Terminal: 512 MB, 16 MB of output, closed after 15 minutes without keystrokes.

## Isolation of run containers

Every run and terminal container is started with: `--network none`, `--read-only`, a tmpfs `/tmp` with `noexec,nosuid`,
`--cap-drop ALL`, `--security-opt no-new-privileges`, `--memory` equal to `--memory-swap`, `--cpus 1`, `--pids-limit`,
`--ulimit fsize` and `nofile`, `--pull never`, and a non-root `--user`. Only the run's own workdir is bound, at `/work`.
`docker.test.js` checks these flags on a live container with `docker inspect`, and checks behaviour: no network, no
writes outside the workdir, no execution from `/tmp`, OOM at the memory cap (reported as 137), a fork bomb stopped by the
pids limit, output and file-size caps, timeouts, and removal of every container on timeout, kill, socket close and
server shutdown.

Run the suite on the host with:

```sh
cd server && node --no-warnings=ExperimentalWarning --test modules/run/docker.test.js
```

It skips, with the reason printed, when the daemon is unreachable or an image is missing.

## Known limits

- **A model or preview page that never ends can freeze the Kiln tab.** Preview frames are sandboxed, but they share the
  browser process with Kiln, so `while (true) {}` in a model (or any preview page) blocks the tab until it is reloaded.
  Reloading recovers: a model page builds only when Kiln sends it a model, so nothing runs again on load.
- **The runtime folder holds `three.js` and `kiln-model.js`** as well as `runtime.js`: the model viewer and model pages
  import `three` and the engine through the import map. Rebuild them with `build-runtime.js` together with the Reel runtime.
- **Terminals sync one way.** A terminal starts with the project's files, and every later project edit is copied into
  its `/work` about 300 ms after the last edit. Changes made in the terminal are not copied back. When a project file
  changes, the terminal's copy of that file is overwritten; a file the project deletes is removed from the terminal.
- **The terminal's toolchain** is the image of the first runnable file in the project, in alphabetical order. A new
  project starts with `app.js`, so its terminal is Node: `python3` is not there. Open a new terminal in a Python project
  to get Python.
- **Socket access is root-equivalent** (see above). Kiln cannot yet use a remote daemon; it needs the unix socket.
- **Not tested:** cgroup v2 hosts, rootless Docker, gVisor/Sysbox runtimes, and more than one Kiln server on one daemon
  (each server only clears containers of its own data directory, so two servers with different data directories on one
  daemon are safe, but nothing here tests it).
- **Non-root server.** When the server is not root, run containers use the server's own uid (1000 in the image), so the
  server can delete the workdirs it creates. This was tested with a non-root user in the docker group.
