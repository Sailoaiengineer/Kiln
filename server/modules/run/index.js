// Module: run. Contract: export default { name, migrations, init(ctx), close?(ctx) }.
// A run belongs to the socket that started it: output and exit go only there, and closing that socket kills it.
// Every run is announced to project:<id> (run.started / run.finished) so teammates see who is running what.
import { execFile } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpError, str } from '../../lib/http.js';
import { requireRole, newId } from '../../lib/access.js';
import { LANGUAGES, detectLanguage, planRun, availability } from './languages.js';
import { parseDiagnostics } from './diagnostics.js';
import { createSandbox, blockedAncestor } from './sandbox.js';
import { initPreview } from './preview.js';
import { initTerminal } from './terminal.js';

const MAX_RUNS_PER_USER = 2;
const MAX_RUNS_PER_PROJECT = 6;
const PARSE_CAP = 256 * 1024; // chars of output kept for diagnostics; the live stream is not capped here
const LIMITS = { outputBytes: 1024 * 1024, pids: 64, fileMb: 50 };
const SHELL_MS = 60 * 60 * 1000;
// Process driver only: HOME moves to the run workdir, so rustup and cargo need their host homes spelled out.
const HOST_ENV = () => ({ RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'), CARGO_HOME: process.env.CARGO_HOME ?? join(homedir(), '.cargo') });

const states = new WeakMap(); // ctx -> { runs, terminals }: per app instance, so several apps can boot in one process

function parseArgs(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 20 || v.some((a) => typeof a !== 'string' || a.length > 200)) {
    throw new HttpError(400, 'args must be up to 20 strings of up to 200 characters each');
  }
  return v;
}

// listener: { output(runId, stream, data), exit(runId, result) }. Returns { runId, language, handle }.
async function startRun(ctx, runs, sandbox, { user, client, projectId, entry, args, listener }) {
  requireRole(ctx.db, projectId, user.id, 'Editor');
  const files = await ctx.services.sync.getProjectFiles(projectId);
  if (!files.has(entry)) throw new HttpError(400, `No such file: ${entry}`);
  const language = detectLanguage(entry, files);
  if (!language) throw new HttpError(400, `${entry} is not a file in a language Kiln can run`);
  const toolchain = (await languages(ctx)).find((l) => l.id === language);
  if (!toolchain?.available) throw new HttpError(400, `${toolchain?.name ?? language} is not available here: ${toolchain?.version ?? 'not installed on this host'}`);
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
    listener.output(runId, stream, data);
  };
  let handle;
  try {
    const plan = planRun(language, entry, files, args);
    handle = sandbox.run({ files, steps: plan.steps, limits: LIMITS, image: plan.image, env: { ...hostEnv(ctx), ...plan.env }, onOutput });
  } catch (e) {
    throw new HttpError(400, e.message); // planRun and the sandbox reject bad input with plain errors
  }
  runs.set(runId, { runId, userId: user.id, projectId, client, handle });
  ctx.hub.publish(`project:${projectId}`, { t: 'run.started', projectId, userId: user.id, runId, entry });

  const finish = (result) => {
    runs.delete(runId);
    listener.exit(runId, { ...result, diagnostics: parseDiagnostics(language, kept) });
    ctx.hub.publish(`project:${projectId}`, { t: 'run.finished', projectId, userId: user.id, runId, entry, code: result.code ?? null, signal: result.signal ?? null, timedOut: !!result.timedOut });
  };
  handle.done.then(finish, (e) => {
    ctx.log('error', e);
    finish({ error: 'The sandbox could not run this program', code: null, signal: null, timedOut: false, durationMs: 0 });
  });
  return { runId, language, handle };
}

// Docker: a shell in the image of the project's first runnable language (bash when there is none).
async function startShell(ctx, sandbox, { user, projectId, listener }) {
  requireRole(ctx.db, projectId, user.id, 'Editor');
  const files = await ctx.services.sync.getProjectFiles(projectId);
  const first = [...files.keys()].sort().find((p) => detectLanguage(p, files));
  const id = first ? detectLanguage(first, files) : 'bash';
  const handle = sandbox.run({
    files, steps: [{ label: 'sh', cmd: ['sh', '-i'], timeoutMs: SHELL_MS }], limits: LIMITS,
    image: LANGUAGES.find((l) => l.id === id).image, env: {}, onOutput: (_stream, data) => listener.output(data),
  });
  handle.done.then(listener.exit, (e) => { ctx.log('error', e); listener.exit({ code: null }); });
  return handle;
}

const SANDBOX_UID = 65534;
let sandboxReadable; // process driver as root: language id -> whether the sandbox user can run its probe (cached)

// Host toolchains under /root (rustup) are unreadable to the sandbox user, so probe them as that user.
const probeAsSandboxUser = (argv) => new Promise((resolve) => {
  execFile(argv[0], argv.slice(1), { uid: SANDBOX_UID, gid: SANDBOX_UID, cwd: tmpdir(), timeout: 5000 }, (err) => resolve(!err));
});

// Docker: every configured image is a language we can run, so report them all (the host has no toolchains to probe).
async function languages(ctx) {
  if (ctx.config.sandbox === 'docker') return LANGUAGES.map(({ id, name, extensions }) => ({ id, name, extensions, available: true, version: null }));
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
      languages: () => languages(ctx),
    });

    ctx.hub.on('run.', async (client, msg) => {
      const user = client.user;
      switch (msg.t) {
        case 'run.start': {
          const projectId = str(msg.projectId, 'projectId', { max: 100 });
          const entry = str(msg.entry, 'entry', { max: 500 });
          const listener = {
            output: (runId, stream, data) => client.send({ t: 'run.output', runId, stream, data }),
            exit: (runId, result) => client.send({ t: 'run.exit', runId, ...result }),
          };
          const { runId, language } = await startRun(ctx, runs, sandbox, { user, client, projectId, entry, args: parseArgs(msg.args), listener });
          return { runId, language };
        }
        case 'run.stdin': {
          const data = str(msg.data, 'data', { max: 65536 });
          ownRun(runs, msg.runId, user.id).handle.write(data);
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

    ctx.router.get('/api/run/languages', () => languages(ctx));
    ctx.services.run = { languages: () => languages(ctx), detectLanguage };
    initPreview(ctx);
    states.set(ctx, { runs, terminals });
  },
  close(ctx) {
    const s = states.get(ctx);
    if (!s) return;
    s.terminals.closeAll();
    for (const r of s.runs.values()) r.handle.kill();
    states.delete(ctx);
  },
};
