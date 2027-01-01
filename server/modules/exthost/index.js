// Runs VS Code extensions on this computer. Only the desktop app sets config.extHost ({ engineDir, dataDir, projectsDir }); elsewhere the routes say so.
// The engine is VSCodium's extension server. It listens on 127.0.0.1 behind a random token, because extensions can run programs as this user.
import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { join } from 'node:path';
import { HttpError } from '../../lib/http.js';
import { requireRole } from '../../lib/access.js';
import { createMirror } from './mirror.js';

const HOST = '127.0.0.1';
const START_MS = 30_000;
const hosts = new WeakMap(); // ctx -> { engine, mirrors }

const freePort = () => new Promise((done, fail) => {
  const s = net.createServer().once('error', fail);
  s.listen(0, HOST, () => { const { port } = s.address(); s.close(() => done(port)); });
});

async function startEngine({ engineDir, dataDir }, log) {
  const node = join(engineDir, process.platform === 'win32' ? 'node.exe' : 'node');
  if (!existsSync(node)) throw new HttpError(503, 'The extension engine is missing. Reinstall Kiln to use extensions.');
  await mkdir(dataDir, { recursive: true });
  const { commit, quality, extensionEnabledApiProposals: proposals = {} } = JSON.parse(await readFile(join(engineDir, 'product.json'), 'utf8'));
  const token = randomBytes(32).toString('hex'), port = await freePort();
  const tokenFile = join(dataDir, 'token'); // a file, because other programs can read a command line
  await writeFile(tokenFile, token, { mode: 0o600 });
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(ELECTRON_|KILN_|VSCODE_)/.test(k)) delete env[k];
  const child = spawn(node, [join(engineDir, 'out', 'server-main.js'), '--host', HOST, '--port', String(port), '--connection-token-file', tokenFile,
    '--accept-server-license-terms', '--telemetry-level', 'off', '--server-data-dir', join(dataDir, 'data'), '--extensions-dir', join(dataDir, 'extensions')],
  { env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stopping = false, tail = '';
  const exited = new Promise((r) => child.once('exit', (code, signal) => {
    // Diagnostics: an engine that ends on its own is logged with how it ended (Kiln itself keeps running).
    if (!stopping) log('warn', `extension engine exited by itself (code ${code}, signal ${signal})`, tail.slice(-1000).replace(/tkn=[\w-]+/g, 'tkn=…'));
    r(code);
  }));
  const ready = new Promise((ok, fail) => {
    const on = (b) => { tail = (tail + b).slice(-4000); if (/Extension host agent listening/.test(tail)) ok(); };
    child.stdout.on('data', on); child.stderr.on('data', on);
    child.once('error', fail);
    exited.then(() => fail(new Error('the engine stopped')));
    setTimeout(() => fail(new Error('the engine did not start in time')), START_MS).unref();
  });
  const stop = async () => {
    if (child.exitCode !== null || child.pid === undefined) return;
    stopping = true;
    // Extensions start their own programs, and Windows does not end those with the parent.
    if (process.platform === 'win32') await new Promise((r) => execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, r));
    else try { process.kill(-child.pid); } catch { /* already gone */ }
    const late = setTimeout(() => child.kill('SIGKILL'), 5000); // Kiln waits for this to quit, so it must end
    await exited;
    clearTimeout(late);
  };
  const closed = new Promise((r) => child.once('close', r)); // all output read
  let exitCode = null;
  exited.then((code) => { exitCode = code; });
  try { await ready; } catch (e) {
    await stop();
    await Promise.race([closed, new Promise((r) => setTimeout(r, 1000).unref())]);
    const output = tail.slice(-3000).replace(/tkn=[\w-]+/g, 'tkn=…').replaceAll(token, '…');
    log('error', 'extension engine:', e.message, output);
    // The desktop app's log only goes to a console, so keep what the engine said where the person can open it.
    const logFile = join(dataDir, 'engine.log');
    const saved = await writeFile(logFile, `${new Date().toISOString()} ${e.message} (exit code ${exitCode})\n${node} ${join(engineDir, 'out', 'server-main.js')}\n\n${output}\n`).then(() => true, () => false);
    throw new HttpError(503, `Extensions could not start: ${e.message}${exitCode != null ? ` (exit code ${exitCode})` : ''}.${saved ? ` Details: ${logFile}` : ''}`);
  }
  return { authority: `${HOST}:${port}`, token, commit, quality, proposals, exited, stop };
}

// One folder per project: "<name>-<id>". The id at the end finds it again after the project is renamed.
async function folderFor(projectsDir, { id, name }) {
  await mkdir(projectsDir, { recursive: true });
  const tail = '-' + id;
  const found = (await readdir(projectsDir, { withFileTypes: true })).find((e) => e.isDirectory() && e.name.endsWith(tail));
  return join(projectsDir, found?.name ?? (name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'project') + tail);
}

export default {
  name: 'exthost',
  init(ctx) {
    const state = { engine: null, running: null, mirrors: new Map(), closed: false };
    hosts.set(ctx, state);
    // The engine's address while it runs (null otherwise), so the desktop app can let Kiln's page load icons from it.
    ctx.services.exthost = { authority: () => state.running?.authority ?? null };
    const open = () => { if (state.closed) throw new HttpError(503, 'Kiln is closing.'); };
    const engine = () => (state.engine ??= startEngine(ctx.config.extHost, ctx.log).then((e) => {
      state.running = e;
      e.exited.then(() => { state.engine = null; if (state.running === e) state.running = null; });
      return e;
    }, (err) => { state.engine = null; throw err; }));
    const mirror = (project) => {
      if (!state.mirrors.has(project.id)) {
        const { projectsDir, dataDir } = ctx.config.extHost;
        const saveVersion = (path, text) => ctx.services.history?.snapshot(project.id, path, text, [], 'edit');
        const m = folderFor(projectsDir, project).then((root) => createMirror({
          root, stateFile: join(dataDir, 'mirrors', project.id + '.json'), projectId: project.id, sync: ctx.services.sync, saveVersion, log: ctx.log,
        }));
        m.catch(() => state.mirrors.delete(project.id));
        state.mirrors.set(project.id, m);
      }
      return state.mirrors.get(project.id);
    };

    // A deleted project's mirror stops at once, with no last pass: its files stay in the folder on disk.
    ctx.services.projects?.onProjectDeleted?.((id) => {
      const m = state.mirrors.get(id);
      state.mirrors.delete(id);
      return m?.then((x) => x.close({ last: false }), () => {});
    });

    // Starts the engine and the project's folder. The answer holds the token, so only people who can edit (and so run code) get it.
    ctx.router.post('/api/projects/:id/exthost', async ({ params, user }) => {
      requireRole(ctx.db, params.id, user.id, 'Editor');
      if (!ctx.config.extHost) throw new HttpError(501, 'Extensions work in the Kiln desktop app, with "This computer" selected.');
      open();
      const project = ctx.db.prepare('SELECT id, name FROM projects WHERE id = ?').get(params.id);
      const [e, m] = await Promise.all([engine(), mirror(project)]);
      return { authority: e.authority, token: e.token, commit: e.commit, quality: e.quality, proposals: e.proposals, folder: m.root };
    });
  },
  async close(ctx) {
    const state = hosts.get(ctx);
    if (!state) return;
    state.closed = true;
    await (await state.engine?.catch(() => null))?.stop();
    for (const m of state.mirrors.values()) await (await m.catch(() => null))?.close();
    if (ctx.config.extHost) await rm(join(ctx.config.extHost.dataDir, 'token'), { force: true });
  },
};
