// Module: run. Contract: export default { name, migrations, init(ctx), close?(ctx) }.
// A run belongs to the socket that started it: output and exit go only there, and closing that socket kills it.
// Every run is announced to project:<id> (run.started / run.finished) so teammates see who is running what.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpError, str } from '../../lib/http.js';
import { requireRole, newId } from '../../lib/access.js';
import { LANGUAGES, detectLanguage, planRun, availability, stageUnnamed } from './languages.js';
import { parseDiagnostics } from './diagnostics.js';
import { createSandbox, blockedAncestor, missingImages, sweepRunDirs } from './sandbox.js';
import { initPreview } from './preview.js';
import { initFormat } from './format.js';
import { initTerminal } from './terminal.js';
import { keepRunFiles } from './keep.js';

const MAX_RUNS_PER_USER = 2;
const ENTRY_WAIT_MS = 3000;
const MAX_RUNS_PER_PROJECT = 6;
const PARSE_CAP = 1024 * 1024; // chars of output kept for diagnostics; the live stream is not capped here
const LIMITS = { outputBytes: 1024 * 1024, pids: 64, fileMb: 50 };
// On This computer (config.localSignIn) the program is the user's own: it may run for as long as they like (Stop ends it) and
// wait for typed input, and a whole opened folder may go with it. A shared server keeps the short limits. Compiles keep theirs.
const DAY_MS = 24 * 60 * 60 * 1000;
export const runLimits = (local, steps) => (local
  ? { limits: { ...LIMITS, totalBytes: 100 * 1024 * 1024 }, steps: steps.map((s) => (s.label === 'run' ? { ...s, timeoutMs: DAY_MS } : s)) }
  : { limits: LIMITS, steps });
export const SHELL_IDLE_MS = 15 * 60 * 1000; // a docker terminal with no keystrokes for this long is closed (container removed)
const SHELL_MEM_MB = 512;
const SHELL_SYNC_MS = 300;
const SHELL_OUTPUT_BYTES = 16 * 1024 * 1024;
const SHUTDOWN_WAIT_MS = 20000;
// Process driver only: HOME moves to the run workdir, so rustup and cargo need their host homes spelled out.
const HOST_ENV = () => ({ RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'), CARGO_HOME: process.env.CARGO_HOME ?? join(homedir(), '.cargo') });

const states = new WeakMap(); // ctx -> { runs, terminals, sandbox }: per app instance, so several apps can boot in one process

function parseArgs(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 20 || v.some((a) => typeof a !== 'string' || a.length > 200)) {
    throw new HttpError(400, 'args must be up to 20 strings of up to 200 characters each');
  }
  return v;
}

// listener: { output(runId, stream, data), exit(runId, result) }. Returns { runId, language, handle }.
// `asLanguage` (optional) runs an unnamed file as that language from a staged copy; the output and diagnostics name `entry`.
// `entrySha` (optional): SHA-256 of the entry's text (LF line ends) as the person sees it. Their last keystrokes may still be on the way.
async function startRun(ctx, runs, sandbox, { user, client, projectId, entry, args, asLanguage, entrySha, listener }) {
  requireRole(ctx.db, projectId, user.id, 'Editor');
  let files = await ctx.services.sync.getProjectFiles(projectId);
  const current = () => entrySha === undefined || (files.has(entry) && createHash('sha256').update(files.get(entry).replace(/\r\n/g, '\n')).digest('hex') === entrySha);
  for (const end = Date.now() + ENTRY_WAIT_MS; !current();) {
    if (Date.now() > end) throw new HttpError(409, 'Your last changes have not arrived yet, so nothing was run. Press Run again.');
    await new Promise((r) => setTimeout(r, 25));
    files = await ctx.services.sync.getProjectFiles(projectId);
  }
  if (!files.has(entry)) throw new HttpError(400, `No such file: ${entry}`);
  let language = detectLanguage(entry, files);
  let staged = null;
  if (asLanguage !== undefined) {
    if (!LANGUAGES.some((l) => l.id === asLanguage)) throw new HttpError(400, `Unknown language: ${asLanguage}`);
    language = asLanguage;
    staged = stageUnnamed(language, entry, files);
  }
  if (!language) throw new HttpError(400, `${entry} is not a file in a language Kiln can run`);
  // The name the program sees (staged) and the name the user sees (entry) differ only for an unnamed file.
  const runFiles = staged?.files ?? files;
  const runEntry = staged?.entry ?? entry;
  // Only where the toolchain prints an error location is the staged name changed (`"main.py", line 3`, `main.c:3:5`, `main.cs(3,5)`).
  // Every other word, including the program's own prints, is passed on as written.
  // shortcut: a program that prints text shaped like one of those locations is renamed too; a name split across two output chunks is not (diagnostics are parsed from the raw text).
  const stagedAt = staged && new RegExp(`(?<![\\w.-])${runEntry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?="?(?:,? line \\d| on line \\d|: line \\d| line \\d|:\\d|\\(\\d))`, 'g');
  const shown = (text) => (stagedAt ? text.replace(stagedAt, entry) : text);
  const toolchain = (await languages(ctx, sandbox)).find((l) => l.id === language);
  if (!toolchain?.available) throw new HttpError(400, `${toolchain?.name ?? language} is not installed on this computer (or not on PATH). Install it, restart Kiln, and run again.`);
  // A linked folder's binary files, read-only copies for the program. Read before the limit checks below, which
  // run synchronously up to runs.set, so concurrent starts still cannot both pass.
  const folderBinaries = await ctx.services.folder.binariesFor(projectId, new Set(files.keys()));
  if ([...runs.values()].filter((r) => r.userId === user.id).length >= MAX_RUNS_PER_USER) {
    throw new HttpError(429, `You already have ${MAX_RUNS_PER_USER} runs going. Wait for one to finish or stop it.`);
  }
  if ([...runs.values()].filter((r) => r.projectId === projectId).length >= MAX_RUNS_PER_PROJECT) {
    throw new HttpError(429, `This project already has ${MAX_RUNS_PER_PROJECT} runs going. Wait for one to finish.`);
  }

  // From the limit checks to runs.set nothing awaits, so concurrent starts cannot both pass.
  const runId = newId('r_');
  let kept = '';
  const onOutput = (stream, data) => {
    if (kept.length < PARSE_CAP) kept += data.slice(0, PARSE_CAP - kept.length);
    listener.output(runId, stream, shown(data));
  };
  let handle;
  try {
    const plan = planRun(language, runEntry, runFiles, args);
    handle = sandbox.run({
      files: runFiles, ...runLimits(ctx.config.localSignIn, plan.steps), image: plan.image, env: { ...hostEnv(ctx), ...plan.env }, onOutput,
      extraFiles: folderBinaries.files,
      onInputWait: () => listener.waiting?.(runId),
      // What the run step leaves behind is kept (see keep.js). Called with the work folder before it is deleted.
      onRunStep: (workdir, before) => keepRunFiles({ ctx, workdir, before, projectId, userId: user.id, startFiles: files, startBinaries: folderBinaries.shas, stagedName: staged ? runEntry : null }),
    });
  } catch (e) {
    throw new HttpError(400, e.message); // planRun and the sandbox reject bad input with plain errors
  }
  runs.set(runId, { runId, userId: user.id, projectId, client, handle });
  ctx.hub.publish(`project:${projectId}`, { t: 'run.started', projectId, userId: user.id, runId, entry });

  const finish = (result) => {
    runs.delete(runId);
    const diagnostics = parseDiagnostics(language, kept, handle.workdir).map((d) => ({ ...d, file: d.file === runEntry ? entry : d.file }));
    listener.exit(runId, { ...result, diagnostics });
    ctx.hub.publish(`project:${projectId}`, { t: 'run.finished', projectId, userId: user.id, runId, entry, code: result.code ?? null, signal: result.signal ?? null, timedOut: !!result.timedOut });
  };
  handle.done.then(finish, (e) => {
    ctx.log('error', e);
    finish({ error: 'The sandbox could not run this program', code: null, signal: null, timedOut: false, durationMs: 0 });
  });
  // The socket closed while the run was starting: onClose found no run then, and on This computer nothing else would end it.
  if (client && !ctx.hub.clients.has(client)) handle.kill();
  return { runId, language, handle };
}

// Docker: a shell in the image of the project's first runnable language (bash when there is none), one container per terminal.
async function startShell(ctx, sandbox, { user, projectId, cols, rows, listener }) {
  requireRole(ctx.db, projectId, user.id, 'Editor');
  const files = await ctx.services.sync.getProjectFiles(projectId);
  const first = [...files.keys()].sort().find((p) => detectLanguage(p, files));
  const id = first ? detectLanguage(first, files) : 'bash';
  const handle = await sandbox.open({
    files, image: LANGUAGES.find((l) => l.id === id).image, cmd: ['sh', '-i'], env: {}, cols, rows,
    limits: LIMITS, memMb: SHELL_MEM_MB, idleMs: SHELL_IDLE_MS, outputBytes: SHELL_OUTPUT_BYTES,
    onOutput: (_stream, data) => listener.output(data),
  });
  // Project edits reach the open terminal's workspace (one way; a burst of edits is sent once, 300 ms after the last).
  let timer = null;
  const push = () => ctx.services.sync.getProjectFiles(projectId).then((f) => handle.sync(f), (e) => ctx.log('error', e));
  const unsubscribe = ctx.services.sync.onDocUpdate(`project:${projectId}`, () => { clearTimeout(timer); timer = setTimeout(push, SHELL_SYNC_MS); });
  handle.done.then((r) => { clearTimeout(timer); unsubscribe(); listener.exit(r); }, (e) => { clearTimeout(timer); unsubscribe(); ctx.log('error', e); listener.exit({ code: null }); });
  return handle;
}

const SANDBOX_UID = 65534;
let sandboxReadable; // process driver as root: language id -> whether the sandbox user can run its probe (cached)

// Host toolchains under /root (rustup) are unreadable to the sandbox user, so probe them as that user.
const probeAsSandboxUser = (argv) => new Promise((resolve) => {
  execFile(argv[0], argv.slice(1), { uid: SANDBOX_UID, gid: SANDBOX_UID, cwd: tmpdir(), timeout: 5000 }, (err) => resolve(!err));
});

// Docker: a language is available when its image is in the local image store (pull with scripts/pull-images.sh).
// Pure: takes what the daemon reported, so the rule can be tested without docker.
export function toolchainsFromImages(present, daemonError) {
  return LANGUAGES.map(({ id, name, extensions, image }) => {
    const has = !daemonError && present.has(image);
    const version = has ? image : daemonError ? `docker daemon not reachable: ${daemonError}` : `image ${image} is not pulled (run scripts/pull-images.sh)`;
    return { id, name, extensions, available: has, version };
  });
}

async function languages(ctx, sandbox) {
  if (ctx.config.sandbox === 'docker') {
    const { daemonError, present } = await sandbox.imageStatus();
    return toolchainsFromImages(present, daemonError);
  }
  const list = await availability();
  if (process.getuid?.() !== 0) return list;
  sandboxReadable ??= Promise.all(LANGUAGES.map(async (l) => [l.id, await probeAsSandboxUser(l.probe)])).then((e) => new Map(e));
  const readable = await sandboxReadable;
  return list.map((l) => (l.available && !readable.get(l.id) ? { ...l, available: false, version: 'toolchain not readable by sandbox user' } : l));
}

function hostEnv(ctx) {
  if (ctx.config.sandbox !== 'process') return {};
  return HOST_ENV();
}

function ownRun(runs, runId, userId) {
  const r = runs.get(str(runId, 'runId', { max: 100 }));
  if (!r || r.userId !== userId) throw new HttpError(404, 'No such run');
  return r;
}

// Startup check for the docker driver: daemon reachable, leftover containers of this install removed, missing images named.
// Logs only; a missing daemon or image shows up as available=false, the server still starts.
async function checkDocker(ctx, sandbox) {
  const swept = await sandbox.sweep().catch((e) => ctx.log('warn', `sandbox: could not clear leftover containers: ${e.message}`));
  if (swept) ctx.log('info', `sandbox: removed ${swept} leftover run container(s) from an earlier server process`);
  const { daemonError, missing } = await missingImages(sandbox, LANGUAGES.map((l) => l.image));
  if (daemonError) {
    ctx.log('warn', `sandbox: docker daemon not reachable (${daemonError}). Code runs and terminals fail until it is. Check the docker socket and DOCKER_HOST.`);
  } else if (missing.length) {
    ctx.log('warn', `sandbox: docker images missing: ${missing.join(', ')}. Those languages show as unavailable. Run scripts/pull-images.sh.`);
  }
}

export default {
  name: 'run',
  migrations: [],
  init(ctx) {
    const runs = new Map(); // runId -> { runId, userId, projectId, client, handle }
    const sandbox = createSandbox(ctx.config);
    const blocked = process.getuid?.() === 0 && ctx.config.sandbox !== 'docker' ? blockedAncestor(ctx.config.dataDir) : null;
    if (blocked) ctx.log('warn', `run: code runs will fail with "Permission denied": the sandbox user (uid 65534) cannot enter ${blocked}. Set KILN_DATA to a folder outside it, e.g. /var/lib/kiln.`);
    const terminals = initTerminal(ctx, {
      files: (projectId) => ctx.services.sync.getProjectFiles(projectId),
      start: (opts) => startRun(ctx, runs, sandbox, opts),
      shell: (opts) => startShell(ctx, sandbox, opts),
      languages: () => languages(ctx, sandbox),
    });

    ctx.hub.on('run.', async (client, msg) => {
      const user = client.user;
      switch (msg.t) {
        case 'run.start': {
          const projectId = str(msg.projectId, 'projectId', { max: 100 });
          const entry = str(msg.entry, 'entry', { max: 500 });
          const asLanguage = str(msg.language, 'language', { max: 50, optional: true });
          const entrySha = str(msg.sha, 'sha', { max: 64, optional: true });
          const listener = {
            output: (runId, stream, data) => client.send({ t: 'run.output', runId, stream, data }),
            waiting: (runId) => client.send({ t: 'run.waiting', runId }), // the program reads its input now
            exit: (runId, result) => client.send({ t: 'run.exit', runId, ...result }),
          };
          const { runId, language } = await startRun(ctx, runs, sandbox, { user, client, projectId, entry, args: parseArgs(msg.args), asLanguage, entrySha, listener });
          return { runId, language };
        }
        case 'run.stdin': {
          const data = str(msg.data, 'data', { max: 65536 });
          ownRun(runs, msg.runId, user.id).handle.write(data);
          return {};
        }
        case 'run.stdin.end': {
          ownRun(runs, msg.runId, user.id).handle.closeStdin();
          return {};
        }
        case 'run.kill': {
          ownRun(runs, msg.runId, user.id).handle.kill();
          return {};
        }
        default: throw new HttpError(400, `Unknown run message ${msg.t}`);
      }
    });

    ctx.hub.onClose((client) => {
      for (const r of runs.values()) if (r.client === client) r.handle.kill();
    });

    ctx.router.get('/api/run/languages', () => languages(ctx, sandbox));
    ctx.services.run = { languages: () => languages(ctx, sandbox), detectLanguage };
    initPreview(ctx);
    initFormat(ctx, sandbox, LIMITS);
    states.set(ctx, { runs, terminals, sandbox });
    if (ctx.config.sandbox === 'docker') checkDocker(ctx, sandbox).catch((e) => ctx.log('error', e));
    // Two days: longer than a run may last (DAY_MS on This computer), so a run of another server on this data dir is never touched.
    sweepRunDirs(ctx.config.dataDir, 2 * DAY_MS).then((n) => { if (n) ctx.log('info', `run: removed ${n} leftover run folder(s)`); }, (e) => ctx.log('warn', `run: could not clear leftover run folders: ${e.message}`));
  },
  async close(ctx) {
    const s = states.get(ctx);
    if (!s) return;
    states.delete(ctx);
    // Kill every run and terminal, then wait until their containers are removed (docker rm -f runs before done settles).
    const ended = [...s.runs.values()].map((r) => r.handle.done.catch(() => {}));
    for (const r of s.runs.values()) r.handle.kill();
    ended.push(s.terminals.closeAll());
    let timer;
    await Promise.race([
      Promise.allSettled(ended),
      new Promise((r) => { timer = setTimeout(r, SHUTDOWN_WAIT_MS); timer.unref(); }),
    ]);
    clearTimeout(timer);
  },
};
