// Sandbox for user code. Each run gets a fresh workdir under <dataDir>/runs; its steps run there one after another.
// 'process' (dev/test): prlimit wrapper, own process group, uid 65534 when root.
//   shortcut: no filesystem or network isolation (a step can reach any path its uid can), dev/test only, use docker in production.
// 'docker' (production): one container per step, no network, cgroup limits, read-only root fs, workdir bind-mounted at /work.
//   Terminals (openShell): one container per shell with the same flags. Attach, start, resize and wait go through the
//   Engine API on the socket, because only that can resize the container's pty.
import { spawn, spawnSync, execFile } from 'node:child_process';
import { winCommand } from './wincmd.js';
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import { chown, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';
import { KEEP, snapshot } from './output.js';
import { watchInput } from './input-wait.js';

const execFileP = promisify(execFile);
const MB = 1024 * 1024;
const MAX_FILES = 2000;
const MAX_TOTAL_BYTES = 5 * MB;
const MAX_PATH = 256;
const SANDBOX_UID = 65534;
const ROOT = process.getuid?.() === 0;
// Docker runs code as 65534 when the server is root, else as the server's own uid, so the server owns the workdirs it deletes.
const DOCKER_UID = ROOT ? SANDBOX_UID : (process.getuid?.() ?? SANDBOX_UID);
const DEFAULT_PATH = '/usr/local/bin:/usr/bin:/bin';
const DOCKER_DEFAULT_MEM_MB = 1024; // cgroup cap for a step with memMb null (JVM and Go reserve address space, not RAM)
const DOCKER_NOFILE = 1024;
const DOCKER_SOCKET = '/var/run/docker.sock';
const STDIO_GRACE_MS = 1000; // after exit, wait this long for pipes to close (escaped grandchildren may hold them)
const IMAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/; // a leading '-' would be read by docker as an option
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isPosInt = (x) => Number.isInteger(x) && x > 0;

export const RM_RETRY = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };

// Run folders left behind by a server that was killed mid-run (the app closed, a crash) are never deleted by their run.
// Removes those under <dataDir>/runs not touched for maxAgeMs (longer than any run may last). Returns how many it removed.
export async function sweepRunDirs(dataDir, maxAgeMs, now = Date.now()) {
  const root = path.join(path.resolve(dataDir), 'runs');
  const names = await readdir(root).catch(() => []);
  let n = 0;
  for (const name of names) {
    const dir = path.join(root, name);
    const st = await stat(dir).catch(() => null);
    if (!st?.isDirectory() || now - st.mtimeMs < maxAgeMs) continue;
    if (await rm(dir, RM_RETRY).then(() => true, () => false)) n++;
  }
  return n;
}

// The process driver runs steps as uid 65534, which must be able to enter every folder above the data dir.
// Returns the first folder that blocks it (no o+x), or null.
export function blockedAncestor(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const st = statSync(d, { throwIfNoEntry: false });
    if (st && !(st.mode & 0o001)) return d;
    if (d === path.dirname(d)) return null;
  }
}

// Hardening shared by runs and terminals. Every flag here is part of the isolation contract (see docker.test.js).
export function dockerFlags({ name, workdir, env = {}, memMb = null, pids = 64, fileMb = 50, cpuSec = null, user = `${SANDBOX_UID}:${SANDBOX_UID}`, runtime = null, labels = [] }) {
  const bytes = fileMb * MB;
  const mem = memMb ?? DOCKER_DEFAULT_MEM_MB;
  const vars = { HOME: '/work', TMPDIR: '/tmp', LANG: 'C.UTF-8', ...env };
  return [
    '--name', name,
    ...labels.flatMap((l) => ['--label', l]),
    '--pull', 'never', // a missing image fails fast; the server never pulls at run time
    '--network', 'none',
    '--memory', `${mem}m`, '--memory-swap', `${mem}m`, // equal to --memory: no swap
    '--cpus', '1', '--pids-limit', String(pids),
    '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
    '--user', user, '--security-opt', 'no-new-privileges', '--cap-drop', 'ALL',
    '--ulimit', `fsize=${bytes}:${bytes}`, '--ulimit', `nofile=${DOCKER_NOFILE}:${DOCKER_NOFILE}`,
    ...(cpuSec ? ['--ulimit', `cpu=${cpuSec}:${cpuSec}`] : []),
    ...(runtime ? ['--runtime', runtime] : []),
    ...Object.entries(vars).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    '-v', `${workdir}:/work`, '-w', '/work',
  ];
}

export function dockerArgs(opts) {
  return ['run', '--rm', '-i', ...dockerFlags(opts), opts.image, ...opts.cmd];
}

// Unix socket of the docker daemon. The Engine API is only spoken over a unix socket (the CLI reads the same DOCKER_HOST).
function dockerSocket() {
  const host = process.env.DOCKER_HOST;
  if (!host) return DOCKER_SOCKET;
  if (!host.startsWith('unix://')) throw new Error(`KILN_SANDBOX=docker needs DOCKER_HOST to be a unix socket, got ${host}`);
  return host.slice('unix://'.length);
}

export function createSandbox(config) {
  const driver = config.sandbox;
  if (driver !== 'process' && driver !== 'docker') throw new Error(`sandbox driver must be 'process' or 'docker', got '${driver}'`);
  const dataDir = path.resolve(config.dataDir);
  const prlimit = driver === 'process' && spawnSync('prlimit', ['--version'], { stdio: 'ignore' }).status === 0;
  const ctx = { driver, dataDir, prlimit, runtime: null, labels: [] };
  if (driver === 'docker') {
    if (dataDir.includes(':')) throw new Error(`KILN_DATA must not contain ':' with the docker sandbox (got ${dataDir})`);
    ctx.socket = dockerSocket();
    ctx.runtime = config.dockerRuntime || process.env.KILN_DOCKER_RUNTIME || null; // e.g. runsc (gVisor) or sysbox-runc
    // Labels tie containers to this data dir, so the startup sweep only removes this installation's leftovers.
    const instance = createHash('sha256').update(dataDir).digest('hex').slice(0, 16);
    ctx.labels = [`kiln.instance=${instance}`];
    const sb = { driver, run: (opts) => startRun(opts, ctx) };
    let seen = null; // { at, daemonError, present }: short cache, so /api/run/languages does not spawn docker per request
    sb.imageStatus = async () => {
      if (seen && Date.now() - seen.at < 5000) return seen;
      const r = await execFileP('docker', ['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}'], { timeout: 10000 }).then(
        (o) => ({ daemonError: null, present: new Set(o.stdout.split('\n').map((s) => s.trim()).filter(Boolean)) }),
        (e) => ({ daemonError: (e.stderr || e.message || '').trim().split('\n')[0], present: new Set() }),
      );
      seen = { at: Date.now(), ...r };
      return seen;
    };
    sb.sweep = async () => {
      const { stdout } = await execFileP('docker', ['ps', '-aq', '--filter', `label=${ctx.labels[0]}`], { timeout: 10000 });
      const ids = stdout.split('\n').filter(Boolean);
      if (ids.length) await execFileP('docker', ['rm', '-f', ...ids], { timeout: 30000 });
      return ids.length;
    };
    sb.open = (opts) => openShell(opts, ctx);
    return sb;
  }
  return { driver, run: (opts) => startRun(opts, ctx) };
}

function checkPath(p) {
  if (typeof p !== 'string' || p.length === 0 || p.length > MAX_PATH) throw new Error(`file path must be 1-${MAX_PATH} characters`);
  if (p.includes('\0')) throw new Error('file path contains a NUL byte');
  if (p.startsWith('/') || p.includes('\\')) throw new Error(`file path must be relative with '/' separators: ${p}`);
  if (p.split('/').some((s) => s === '' || s === '.' || s === '..')) throw new Error(`file path has an empty, '.' or '..' segment: ${p}`);
}

function checkFiles(files, { totalBytes = MAX_TOTAL_BYTES } = {}) {
  const entries = [...(files instanceof Map ? files : Object.entries(files ?? {}))];
  if (entries.length > MAX_FILES) throw new Error(`too many files: ${entries.length} (max ${MAX_FILES})`);
  const paths = new Set(entries.map(([p]) => p));
  let total = 0;
  for (const [p, content] of entries) {
    checkPath(p);
    if (typeof content !== 'string') throw new Error(`content of ${p} must be a string`);
    total += Buffer.byteLength(content);
    const segs = p.split('/');
    for (let i = 1; i < segs.length; i++) {
      const dir = segs.slice(0, i).join('/');
      if (paths.has(dir)) throw new Error(`${dir} is both a file and a directory`);
    }
  }
  if (total > totalBytes) throw new Error(`files total ${total} bytes (max ${Math.floor(totalBytes / MB)} MB)`);
  return entries;
}

function checkSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) throw new Error('steps must be a non-empty array');
  steps.forEach((s, i) => {
    const n = i + 1;
    if (!Array.isArray(s?.cmd) || s.cmd.length === 0 || s.cmd.some((a) => typeof a !== 'string' || a.includes('\0'))) {
      throw new Error(`step ${n}: cmd must be a non-empty array of strings`);
    }
    if (!isPosInt(s.timeoutMs) || s.timeoutMs > 2 ** 31 - 1) throw new Error(`step ${n}: timeoutMs must be a positive integer`);
    if (s.memMb != null && !isPosInt(s.memMb)) throw new Error(`step ${n}: memMb must be a positive integer or null`);
  });
}

function checkEnv(env = {}) {
  for (const [k, v] of Object.entries(env)) {
    if (!ENV_KEY_RE.test(k) || typeof v !== 'string' || v.includes('\0')) throw new Error(`invalid env entry: ${k}`);
  }
  return env;
}

function limitsOf(limits) {
  const lim = {
    outputBytes: limits?.outputBytes ?? MB,
    pids: limits?.pids ?? 64,
    fileMb: limits?.fileMb ?? 50,
    cpuSec: limits?.cpuSec ?? null,
  };
  if (!isPosInt(lim.outputBytes) || !isPosInt(lim.pids) || !isPosInt(lim.fileMb) || (lim.cpuSec !== null && !isPosInt(lim.cpuSec))) {
    throw new Error('limits must be positive integers');
  }
  return lim;
}

// shortcut: RLIMIT_NPROC counts every process of the uid, so it is set only when steps run as the sandbox uid (root case); as a normal user the pids cap is not enforced.
function prlimitArgs(lim, memMb) {
  return [
    ...(ROOT ? [`--nproc=${lim.pids}`] : []),
    `--fsize=${lim.fileMb * MB}`,
    ...(lim.cpuSec ? [`--cpu=${lim.cpuSec}`] : []),
    ...(memMb != null ? [`--as=${memMb * MB}`] : []),
  ];
}

// SIGKILL the whole process group (pid is the group leader because spawn is detached).
function killGroup(pid) {
  if (process.platform === 'win32') { spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }).on('error', () => {}); return; }
  try { process.kill(-pid, 'SIGKILL'); } catch { /* group already gone */ }
}

// The uid that owns a fresh workdir: the uid the code runs as (process root case, or docker).
const ownerFor = (driver) => (driver === 'docker' ? DOCKER_UID : SANDBOX_UID);

// Creates the workdir and writes the project files into it, owned by the uid that runs the code.
async function writeWorkspace(workdir, entries, owner, extra = []) {
  const own = (p) => (ROOT ? chown(p, owner, owner) : undefined);
  const mkdirOwned = async (dir) => {
    await mkdir(dir).catch((e) => { if (e.code !== 'EEXIST') throw e; });
    await own(dir);
  };
  await mkdir(workdir, { mode: 0o700 });
  await own(workdir);
  await mkdirOwned(path.join(workdir, '.tmp'));
  for (const [rel, content] of [...entries, ...extra.map((f) => [f.path, f.bytes])]) {
    const segs = rel.split('/');
    let dir = workdir;
    for (const seg of segs.slice(0, -1)) {
      dir = path.join(dir, seg);
      await mkdirOwned(dir);
    }
    const file = path.join(dir, segs.at(-1));
    await writeFile(file, content, { flag: 'wx' });
    await own(file);
  }
}

// Writes one file into a host staging tree (never into a workdir a container can reach). Owned by the code's uid.
async function stageFile(stage, rel, content, owner) {
  const own = (p) => (ROOT ? chown(p, owner, owner) : undefined);
  await mkdir(stage, { recursive: true });
  await own(stage);
  const segs = rel.split('/');
  let dir = stage;
  for (const seg of segs.slice(0, -1)) {
    dir = path.join(dir, seg);
    await mkdir(dir).catch((e) => { if (e.code !== 'EEXIST') throw e; });
    await own(dir);
  }
  const file = path.join(dir, segs.at(-1));
  await writeFile(file, content);
  await own(file);
}

function startRun({ files, steps, limits, image, env, onOutput = () => {}, extraFiles = [], onRunStep = null, onInputWait = null }, ctx) {
  const entries = checkFiles(files, limits);
  // Binary files a run reads from a linked folder: same path rules, and their own total.
  let extraBytes = 0;
  for (const f of extraFiles) { checkPath(f.path); extraBytes += f.bytes.length; }
  if (extraBytes > KEEP.total) throw new Error(`binary files total ${extraBytes} bytes (max ${KEEP.total / MB} MB)`);
  checkSteps(steps);
  const lim = limitsOf(limits);
  const userEnv = checkEnv(env);
  const isDocker = ctx.driver === 'docker';
  if (isDocker && !IMAGE_RE.test(image ?? '')) throw new Error('docker sandbox needs a valid image name');

  const started = Date.now();
  const containerName = `kiln-run-${randomUUID()}`;
  const workdir = path.join(ctx.dataDir, 'runs', randomUUID());
  const owner = ownerFor(ctx.driver);
  const st = { child: null, stop: null, pending: [], stdinEnded: false, killed: false, truncated: false, outBytes: 0, finished: false };
  const notice = (text) => onOutput('system', text);

  async function prepare() {
    // Parent must stay traversable (0755) for the unprivileged sandbox uid; only the run dir itself is private.
    await mkdir(path.dirname(workdir), { recursive: true, mode: 0o755 });
    await writeWorkspace(workdir, entries, owner, extraFiles);
  }

  function runStep(i) {
    const step = steps[i];
    const label = step.label ?? step.cmd[0];
    // The docker client keeps the host env (it needs its own config); the container gets only dockerArgs' -e list.
    const argv = isDocker
      ? ['docker', ...dockerArgs({
        name: containerName, workdir, image, cmd: step.cmd, env: userEnv, memMb: step.memMb ?? null,
        pids: lim.pids, fileMb: lim.fileMb, cpuSec: lim.cpuSec, user: `${owner}:${owner}`, runtime: ctx.runtime,
        labels: [...ctx.labels, 'kiln.sandbox=run'],
      })]
      : (ctx.prlimit ? ['prlimit', ...prlimitArgs(lim, step.memMb ?? null), '--', ...step.cmd] : step.cmd);
    const childEnv = isDocker
      ? process.env
      : { ...(process.platform === 'win32' ? process.env : {}), PATH: process.env.PATH ?? DEFAULT_PATH, HOME: workdir, LANG: 'C.UTF-8', TMPDIR: path.join(workdir, '.tmp'), ...userEnv }; // Windows needs SystemRoot and friends
    // Windows: kotlinc, groovy, elixir, mvn, npx... are .cmd/.bat files, which spawn can only start through cmd.exe.
    const { file, args, options: winOpts } = winCommand(argv[0], argv.slice(1), { env: childEnv });

    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(file, args, {
          cwd: workdir,
          env: childEnv,
          detached: true,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          ...winOpts,
          ...(!isDocker && ROOT ? { uid: SANDBOX_UID, gid: SANDBOX_UID } : {}),
        });
      } catch (e) {
        notice(`${label} could not start: ${e.message}`);
        resolve({ code: null, signal: null, timedOut: false });
        return;
      }
      st.child = child;
      child.stdin.on('error', () => {}); // EPIPE when the program exits without reading its stdin
      for (const chunk of st.pending.splice(0)) child.stdin.write(chunk);
      if (st.stdinEnded) child.stdin.end();
      if (onInputWait && !isDocker && step.label === 'run' && child.pid) st.input = watchInput(child.pid, onInputWait);

      let exitInfo = null;
      let timedOut = false;
      let stopped = false;
      let settled = false;
      let grace = null;
      const stop = () => { stopped = true; killGroup(child.pid); };
      st.stop = stop;
      const timer = setTimeout(() => {
        timedOut = true;
        notice(`${label} timed out after ${step.timeoutMs} ms`);
        stop();
      }, step.timeoutMs);

      // UTF-8 decoders are per stream so a character split across chunks is reassembled.
      const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
      const onData = (stream) => (buf) => {
        if (st.truncated) return;
        const room = Math.max(lim.outputBytes - st.outBytes, 0);
        const part = buf.length > room ? buf.subarray(0, room) : buf;
        st.outBytes += part.length;
        const text = decoders[stream].write(part);
        if (text) onOutput(stream, text);
        if (part.length < buf.length) {
          st.truncated = true;
          notice(`output limit of ${lim.outputBytes} bytes reached, run stopped`);
          stop();
        }
      };
      child.stdout.on('data', onData('stdout'));
      child.stderr.on('data', onData('stderr'));

      const finish = async () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(grace);
        child.stdout.destroy();
        child.stderr.destroy();
        for (const s of ['stdout', 'stderr']) {
          const tail = decoders[s].end();
          if (tail) onOutput(s, tail);
        }
        st.child = null;
        st.stop = null;
        // A killed docker client leaves its container running; remove it before the workdir is deleted.
        if (stopped && isDocker) await execFileP('docker', ['rm', '-f', containerName]).catch(() => {});
        // Docker reports a SIGKILLed container as 137: that is the memory cap (or the kernel OOM killer) in practice.
        if (isDocker && !stopped && exitInfo?.code === 137) notice(`${label} was killed by the sandbox (137: most likely out of memory)`);
        resolve({ code: exitInfo?.code ?? null, signal: exitInfo?.signal ?? null, timedOut });
      };
      child.on('exit', (code, signal) => {
        exitInfo = { code, signal };
        clearTimeout(timer);
        st.input?.stop();
        killGroup(child.pid); // background jobs left behind must not outlive the step
        grace = setTimeout(finish, STDIO_GRACE_MS);
      });
      child.on('error', (e) => notice(`${label} could not start: ${e.message}`));
      child.on('close', finish);
    });
  }

  async function runSteps() {
    let code = null;
    let signal = null;
    let timedOut = false;
    let failedStep = null;
    for (let i = 0; i < steps.length; i++) {
      if (st.killed || st.truncated) break;
      // The run step's files: what it changed against the work folder just before it. Compile results are not in that set.
      const before = onRunStep && steps[i].label === 'run' ? await snapshot(workdir) : null;
      const r = await runStep(i);
      ({ code, signal } = r);
      if (before) {
        // Kept whatever the outcome: a stopped, timed out or failed program keeps the files it wrote.
        const lines = await onRunStep(workdir, before).catch((e) => [`Not kept: could not check the work folder: ${e.message}.`]);
        for (const line of lines) notice(line);
      }
      timedOut ||= r.timedOut;
      if (r.code !== 0) {
        failedStep = i;
        break;
      }
    }
    return { code, signal, timedOut, killed: st.killed, outputTruncated: st.truncated, durationMs: Date.now() - started, failedStep };
  }

  const write = (data) => {
    if (st.finished || st.stdinEnded) return;
    st.input?.fed();
    if (st.child) st.child.stdin.write(data);
    else st.pending.push(data); // between steps or before the first spawn: delivered to the next step
  };
  // Closing stdin applies to every later step too: a program after an EOF-ed step gets EOF immediately.
  const closeStdin = () => {
    st.stdinEnded = true;
    st.child?.stdin.end();
  };
  const kill = () => {
    if (st.finished) return;
    st.killed = true;
    st.stop?.();
  };

  const done = (async () => {
    try {
      await prepare();
      return await runSteps();
    } catch (e) {
      notice(`could not prepare the run: ${e.message}`);
      return { code: null, signal: null, timedOut: false, killed: st.killed, outputTruncated: false, durationMs: Date.now() - started, failedStep: 0 };
    } finally {
      st.finished = true;
      st.stop?.();
      // Windows: a killed program's files stay locked for a moment after taskkill (EBUSY/EPERM), so removal retries.
      await rm(workdir, RM_RETRY).catch((e) => notice(`could not delete run workspace: ${e.message}`));
    }
  })();

  // workdir: the path the program's output uses (the container's /work, or the host folder for the process driver).
  return { write, closeStdin, kill, done, workdir: isDocker ? '/work' : workdir };
}

// ---- Docker terminals ----

// One Engine API request over the unix socket. Resolves { status, data } (data is parsed JSON when it can be).
function engine(socket, method, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: socket, method, path: urlPath }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = text;
        try { data = text ? JSON.parse(text) : null; } catch { /* plain text error */ }
        resolve({ status: res.statusCode, data });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

// Attaches to a created container before it starts (so no first byte is lost). The 101 upgrade hands back the raw
// tty stream; `head` holds bytes that arrived with the upgrade response.
function attachHijack(socket, name) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: socket, method: 'POST', path: `/containers/${name}/attach?stream=1&stdin=1&stdout=1&stderr=1`,
      headers: { Connection: 'Upgrade', Upgrade: 'tcp' },
    });
    req.on('upgrade', (res, sock, head) => resolve({ socket: sock, head }));
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => reject(new Error(`docker attach failed (${res.statusCode}): ${Buffer.concat(chunks).toString('utf8').trim()}`)));
    });
    req.on('error', reject);
    req.end();
  });
}

// A shell in its own container, same flags as a run, with a pty. Resolves to a handle right away; the container is
// created in the background. handle.done resolves when the shell ends (exit, kill, idle timeout, output cap, error).
async function openShell(o, ctx) {
  const entries = checkFiles(o.files);
  if (!IMAGE_RE.test(o.image ?? '')) throw new Error('docker sandbox needs a valid image name');
  if (!Array.isArray(o.cmd) || o.cmd.length === 0 || o.cmd.some((a) => typeof a !== 'string' || a.includes('\0'))) {
    throw new Error('shell cmd must be a non-empty array of strings');
  }
  const lim = limitsOf(o.limits);
  const userEnv = checkEnv(o.env ?? {});
  const owner = ownerFor('docker');
  const name = `kiln-sh-${randomUUID()}`;
  const workdir = path.join(ctx.dataDir, 'runs', randomUUID());
  const onOutput = o.onOutput ?? (() => {});
  const started = Date.now();
  const decoder = new StringDecoder('utf8');
  let end;
  const ended = new Promise((resolve) => { end = resolve; });
  let killed = false;
  let idle = false;
  let truncated = false;
  let outBytes = 0;
  let socket = null;
  let pendingInput = []; // typed before the container is attached: sent on attach, nothing is dropped
  let idleTimer = null;
  let size = { cols: o.cols, rows: o.rows };
  let running = false;
  let code = null;

  const resizeNow = () => (running && size
    ? engine(ctx.socket, 'POST', `/containers/${name}/resize?h=${size.rows}&w=${size.cols}`).catch(() => {})
    : Promise.resolve());
  const touch = () => {
    if (!o.idleMs) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idle = true;
      onOutput('stdout', `\r\n[closed: no input for ${Math.round(o.idleMs / 1000)} s]\r\n`);
      end();
    }, o.idleMs);
  };
  const onData = (buf) => {
    if (truncated) return;
    const room = Math.max((o.outputBytes ?? 16 * MB) - outBytes, 0);
    const part = buf.length > room ? buf.subarray(0, room) : buf;
    outBytes += part.length;
    const text = decoder.write(part);
    if (text) onOutput('stdout', text);
    if (part.length < buf.length) {
      truncated = true;
      onOutput('stdout', `\r\n[closed: output limit of ${o.outputBytes ?? 16 * MB} bytes reached]\r\n`);
      end();
    }
  };

  // Project -> terminal sync. Changed files are staged on the host and copied in with `docker cp`, which resolves paths
  // inside the container: the server never writes through /work, where a shell user could plant a symlink to a host path.
  // Files the project deleted are removed as the shell user. A project change overwrites the same file in the terminal.
  let mirror = new Map(entries); // the project files /work holds now
  let desired = new Map(entries);
  let syncing = Promise.resolve();
  const applySync = async () => {
    if (!running || killed) return;
    let want;
    try { want = new Map(checkFiles(desired)); } catch (e) { onOutput('stdout', `\r\n[sync stopped: ${e.message}]\r\n`); return; }
    const writes = [...want].filter(([p, c]) => mirror.get(p) !== c);
    if (writes.length) {
      const stage = `${workdir}.sync-${randomUUID()}`;
      try {
        for (const [p, c] of writes) await stageFile(stage, p, c, owner);
        await execFileP('docker', ['cp', `${stage}/.`, `${name}:/work/`], { timeout: 30000 });
        for (const [p, c] of writes) mirror.set(p, c);
      } catch (e) {
        onOutput('stdout', `\r\n[sync failed: ${(e.stderr || e.message || '').trim().split('\n')[0]}]\r\n`);
      } finally {
        await rm(stage, { recursive: true, force: true }).catch(() => {});
      }
    }
    for (const p of [...mirror.keys()].filter((k) => !want.has(k))) {
      await execFileP('docker', ['exec', '-u', `${owner}:${owner}`, name, 'rm', '-rf', '--', `/work/${p}`], { timeout: 30000 })
        .then(() => mirror.delete(p), () => {});
    }
  };
  const sync = (files) => {
    desired = new Map(files);
    syncing = syncing.then(applySync, applySync);
    return syncing;
  };

  const done = (async () => {
    try {
      await mkdir(path.dirname(workdir), { recursive: true, mode: 0o755 });
      await writeWorkspace(workdir, entries, owner);
      if (!killed) {
        await execFileP('docker', ['create', '-i', '-t', ...dockerFlags({
          name, workdir, env: { TERM: 'xterm-256color', PS1: 'kiln:/project$ ', ...userEnv }, memMb: o.memMb ?? null,
          pids: lim.pids, fileMb: lim.fileMb, cpuSec: lim.cpuSec, user: `${owner}:${owner}`, runtime: ctx.runtime,
          labels: [...ctx.labels, 'kiln.sandbox=shell'],
        }), o.image, ...o.cmd], { timeout: 60000 });
      }
      if (!killed) {
        const att = await attachHijack(ctx.socket, name);
        socket = att.socket;
        socket.on('data', onData);
        socket.on('error', () => {});
        socket.on('close', () => setTimeout(end, 1000).unref()); // the waiter below normally reports the exit first
        if (att.head.length) onData(att.head);
        for (const chunk of pendingInput.splice(0)) socket.write(chunk);
        const res = await engine(ctx.socket, 'POST', `/containers/${name}/start`);
        if (res.status >= 300) throw new Error(`docker could not start the shell: ${res.data?.message ?? res.status}`);
        running = true;
        await resizeNow();
        touch();
        await sync(desired);
        engine(ctx.socket, 'POST', `/containers/${name}/wait`).then((w) => { code = w.data?.StatusCode ?? null; end(); }, () => end());
        await ended;
      }
    } catch (e) {
      onOutput('stdout', `\r\n${e.message}\r\n`);
    } finally {
      clearTimeout(idleTimer);
      socket?.destroy();
      await execFileP('docker', ['rm', '-f', name]).catch(() => {});
      await rm(workdir, { recursive: true, force: true }).catch(() => {});
    }
    return {
      code: killed ? null : code, signal: killed ? 'SIGKILL' : null, timedOut: false, killed, idle,
      outputTruncated: truncated, durationMs: Date.now() - started,
    };
  })();

  return {
    write(data) {
      if (killed) return;
      touch();
      if (socket) socket.write(data);
      else pendingInput.push(data);
    },
    resize(cols, rows) {
      size = { cols, rows };
      touch();
      return resizeNow();
    },
    kill() {
      if (killed) return;
      killed = true;
      end();
    },
    sync,
    done,
  };
}

// Images that the given languages need, checked against the local docker image store. Never pulls.
export async function missingImages(sandbox, images) {
  const { daemonError, present } = await sandbox.imageStatus();
  return { daemonError, missing: [...new Set(images)].filter((i) => !present.has(i)) };
}
