// Sandbox for user code. Each run gets a fresh workdir under <dataDir>/runs; its steps run there one after another.
// 'process' (dev/test): prlimit wrapper, own process group, uid 65534 when root.
//   shortcut: no filesystem or network isolation (a step can reach any path its uid can), dev/test only, use docker in production.
// 'docker' (production): one container per step, no network, cgroup limits, read-only root fs, workdir bind-mounted at /work.
import { spawn, spawnSync, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, chown, mkdir, rm, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const MB = 1024 * 1024;
const MAX_FILES = 500;
const MAX_TOTAL_BYTES = 5 * MB;
const MAX_PATH = 256;
const SANDBOX_UID = 65534;
const ROOT = process.getuid?.() === 0;
const DEFAULT_PATH = '/usr/local/bin:/usr/bin:/bin';
const DOCKER_DEFAULT_MEM_MB = 1024; // cgroup cap for a step with memMb null (JVM and Go reserve address space, not RAM)
const STDIO_GRACE_MS = 1000; // after exit, wait this long for pipes to close (escaped grandchildren may hold them)
const IMAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/; // a leading '-' would be read by docker as an option
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isPosInt = (x) => Number.isInteger(x) && x > 0;

// The process driver runs steps as uid 65534, which must be able to enter every folder above the data dir.
// Returns the first folder that blocks it (no o+x), or null.
export function blockedAncestor(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const st = statSync(d, { throwIfNoEntry: false });
    if (st && !(st.mode & 0o001)) return d;
    if (d === path.dirname(d)) return null;
  }
}

export function dockerArgs({ name, workdir, image, cmd, env = {}, memMb = null, pids = 64, fileMb = 50, cpuSec = null }) {
  const bytes = fileMb * MB;
  const vars = { HOME: '/work', TMPDIR: '/tmp', LANG: 'C.UTF-8', ...env };
  return [
    'run', '--rm', '-i', '--name', name,
    '--network', 'none',
    '--memory', `${memMb ?? DOCKER_DEFAULT_MEM_MB}m`, '--cpus', '1', '--pids-limit', String(pids),
    '--read-only', '--tmpfs', '/tmp:rw,size=64m',
    '--user', `${SANDBOX_UID}:${SANDBOX_UID}`, '--security-opt', 'no-new-privileges', '--cap-drop', 'ALL',
    '--ulimit', `fsize=${bytes}:${bytes}`,
    ...(cpuSec ? ['--ulimit', `cpu=${cpuSec}:${cpuSec}`] : []),
    ...Object.entries(vars).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    '-v', `${workdir}:/work`, '-w', '/work',
    image, ...cmd,
  ];
}

export function createSandbox(config) {
  const driver = config.sandbox;
  if (driver !== 'process' && driver !== 'docker') throw new Error(`sandbox driver must be 'process' or 'docker', got '${driver}'`);
  const dataDir = path.resolve(config.dataDir);
  const prlimit = driver === 'process' && spawnSync('prlimit', ['--version'], { stdio: 'ignore' }).status === 0;
  return { driver, run: (opts) => startRun(opts, { driver, dataDir, prlimit }) };
}

function checkPath(p) {
  if (typeof p !== 'string' || p.length === 0 || p.length > MAX_PATH) throw new Error(`file path must be 1-${MAX_PATH} characters`);
  if (p.includes('\0')) throw new Error('file path contains a NUL byte');
  if (p.startsWith('/') || p.includes('\\')) throw new Error(`file path must be relative with '/' separators: ${p}`);
  if (p.split('/').some((s) => s === '' || s === '.' || s === '..')) throw new Error(`file path has an empty, '.' or '..' segment: ${p}`);
}

function checkFiles(files) {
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
  if (total > MAX_TOTAL_BYTES) throw new Error(`files total ${total} bytes (max 5 MB)`);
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
  try { process.kill(-pid, 'SIGKILL'); } catch { /* group already gone */ }
}

function startRun({ files, steps, limits, image, env, onOutput = () => {} }, ctx) {
  const entries = checkFiles(files);
  checkSteps(steps);
  const lim = {
    outputBytes: limits?.outputBytes ?? MB,
    pids: limits?.pids ?? 64,
    fileMb: limits?.fileMb ?? 50,
    cpuSec: limits?.cpuSec ?? null,
  };
  if (!isPosInt(lim.outputBytes) || !isPosInt(lim.pids) || !isPosInt(lim.fileMb) || (lim.cpuSec !== null && !isPosInt(lim.cpuSec))) {
    throw new Error('limits must be positive integers');
  }
  const userEnv = env ?? {};
  for (const [k, v] of Object.entries(userEnv)) {
    if (!ENV_KEY_RE.test(k) || typeof v !== 'string' || v.includes('\0')) throw new Error(`invalid env entry: ${k}`);
  }
  if (ctx.driver === 'docker' && !IMAGE_RE.test(image ?? '')) throw new Error('docker sandbox needs a valid image name');

  const started = Date.now();
  const containerName = `kiln-run-${randomUUID()}`;
  const workdir = path.join(ctx.dataDir, 'runs', randomUUID());
  const st = { child: null, stop: null, pending: [], stdinEnded: false, killed: false, truncated: false, outBytes: 0, finished: false };
  const notice = (text) => onOutput('system', text);

  // Chown only matters when root: the process driver then runs steps as 65534, and docker runs them as 65534 too.
  const own = (p) => (ROOT ? chown(p, SANDBOX_UID, SANDBOX_UID) : undefined);
  async function mkdirOwned(dir) {
    await mkdir(dir).catch((e) => { if (e.code !== 'EEXIST') throw e; });
    await own(dir);
  }

  async function prepare() {
    // Parent must stay traversable (0755) for the unprivileged sandbox uid; only the run dir itself is private.
    await mkdir(path.dirname(workdir), { recursive: true, mode: 0o755 });
    await mkdir(workdir, { mode: 0o700 });
    await own(workdir);
    if (ctx.driver === 'docker' && !ROOT) await chmod(workdir, 0o777);
    await mkdirOwned(path.join(workdir, '.tmp'));
    for (const [rel, content] of entries) {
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

  function runStep(i) {
    const step = steps[i];
    const label = step.label ?? step.cmd[0];
    const isDocker = ctx.driver === 'docker';
    // The docker client keeps the host env (it needs its own config); the container gets only dockerArgs' -e list.
    const argv = isDocker
      ? ['docker', ...dockerArgs({ name: containerName, workdir, image, cmd: step.cmd, env: userEnv, memMb: step.memMb ?? null, pids: lim.pids, fileMb: lim.fileMb, cpuSec: lim.cpuSec })]
      : (ctx.prlimit ? ['prlimit', ...prlimitArgs(lim, step.memMb ?? null), '--', ...step.cmd] : step.cmd);
    const [file, ...args] = argv;
    const childEnv = isDocker
      ? process.env
      : { PATH: process.env.PATH ?? DEFAULT_PATH, HOME: workdir, LANG: 'C.UTF-8', TMPDIR: path.join(workdir, '.tmp'), ...userEnv };

    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(file, args, {
          cwd: workdir,
          env: childEnv,
          detached: true,
          stdio: ['pipe', 'pipe', 'pipe'],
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
        resolve({ code: exitInfo?.code ?? null, signal: exitInfo?.signal ?? null, timedOut });
      };
      child.on('exit', (code, signal) => {
        exitInfo = { code, signal };
        clearTimeout(timer);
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
      const r = await runStep(i);
      ({ code, signal } = r);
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
    } finally {
      st.finished = true;
      st.stop?.();
      await rm(workdir, { recursive: true, force: true }).catch((e) => notice(`could not delete run workspace: ${e.message}`));
    }
  })();

  return { write, closeStdin, kill, done };
}
