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
4. **Language images** (about 7 GB on disk in total; gcc, golang and rust are the largest). Kiln never pulls at run time, so a
   language whose image is missing shows as unavailable:
   ```sh
   scripts/pull-images.sh
   ```
   The list lives in the script and `docker.test.js` checks it against `server/modules/run/languages.js`.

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
| `KILN_PUBLIC_URL` | **yes** | The public address users open, e.g. `https://kiln.example.com`. Used in invite links and OAuth redirects. |
| `DOCKER_GID` | **yes** | Host docker group id, see step 3 above. |
| `KILN_TRUST_PROXY` | recommended | `1` when exactly one reverse proxy that appends to `X-Forwarded-For` sits in front of Kiln. Without it, rate limits see the proxy's address for every user. Leave it unset with no proxy. |
| `KILN_DOCKER_RUNTIME` | no | `--runtime` for run containers, e.g. `runsc`. Empty means the daemon's default. |
| `KILN_MAX_MEMBERS` | no | Members per project (default 50). |
| `KILN_RATE_IP_PER_MIN`, `KILN_RATE_USER_PER_MIN`, `KILN_RATE_WRITES_PER_MIN` | no | Request limits (600, 600 and 240 per minute by default). |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | no | Turn on OAuth sign-in. |

The container already sets `NODE_ENV=production`, `KILN_SANDBOX=docker`, `KILN_DATA=/var/lib/kiln` and
`KILN_DB=/var/lib/kiln/kiln.db`. Do not change `KILN_SANDBOX` to `process` in production: the process driver has no
filesystem or network isolation.

Example `.env`:

```sh
KILN_SECRET_KEY=<openssl rand -hex 32>
KILN_PUBLIC_URL=https://kiln.example.com
KILN_TRUST_PROXY=1
DOCKER_GID=996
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

## Limits

Per run (defaults in `server/modules/run/index.js` and `languages.js`):

- CPU: 1 CPU. Memory: 512 MB for the run step of Python, Ruby, PHP, Bash, C, C++ and Rust; 1 GB for Node, TypeScript,
  Java and Go, and for every compile step. No swap.
- Time: 10 s per run step; 30 s for C and C++ compiles and 60 s for Go and Rust builds.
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
