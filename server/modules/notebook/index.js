// Module: notebook. Runs the cells of a .ipynb in a folder on This computer: one Python kernel (ipykernel through
// jupyter_client, see kernel_bridge.py) per open notebook, started under `unshare --net`, so cell code has no network.
// The kernel belongs to the socket that started it: closing that socket stops it. Messages:
//   nb.start { projectId, path } -> { kernelId, python }   nb.run { kernelId, cells: [{ cellId, code }] }   nb.interrupt / nb.restart / nb.stop { kernelId }
//   pushed: nb.output { kernelId, cellId, output }  nb.clear { kernelId, cellId, wait }  nb.done { kernelId, cellId, status, count }
//           nb.restarted { kernelId }  nb.exit { kernelId, message }
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, str } from '../../lib/http.js';
import { requireRole, newId } from '../../lib/access.js';
import { findPython } from './python.js';

const BRIDGE = fileURLToPath(new URL('./kernel_bridge.py', import.meta.url));
const MAX_KERNELS = 4; // per user
const START_MS = 90_000;
const MAX_CODE = 1_000_000;
// The exact package to install, as Arch (KilnOS) names it, and the pip name for a virtual environment.
export const MISSING = 'Notebooks need the Python package ipykernel, which is not installed. On KilnOS: sudo pacman -S python-ipykernel. In a virtual environment (.venv): pip install ipykernel.';
export const NO_NET = 'Kiln could not turn off the network for the notebook, so its cells do not run. Kiln needs the unshare program (util-linux) and user namespaces turned on.';
// Windows and macOS have no unshare, so cells could only run with the network on. They are refused there with a plain reason.
export const NO_NET_HERE = 'Notebook cells run only on Linux for now: Kiln turns the network off for them with unshare, which this system does not have.';

const states = new WeakMap(); // ctx -> kernels

export default {
  name: 'notebook',
  migrations: [],
  init(ctx) {
    const kernels = new Map(); // kernelId -> { kernelId, userId, client, proc, ready, ended }
    states.set(ctx, kernels);

    const own = (client, kernelId) => {
      const k = kernels.get(kernelId);
      if (!k || k.userId !== client.user.id) throw new HttpError(404, 'That notebook kernel is not running. Run a cell to start it.');
      return k;
    };
    const send = (k, op) => { if (!k.ended && k.proc.stdin.writable) k.proc.stdin.write(JSON.stringify(op) + '\n'); };
    function end(k, message) {
      if (k.ended) return;
      k.ended = true;
      kernels.delete(k.kernelId);
      try { process.kill(-k.proc.pid, 'SIGKILL'); } catch {} // the bridge and the kernel it started
      if (message) k.client.send({ t: 'nb.exit', kernelId: k.kernelId, message });
    }

    async function start(client, projectId, path) {
      requireRole(ctx.db, projectId, client.user.id, 'Editor');
      const file = await ctx.services.folder?.localFile(projectId, path);
      if (!file || !/\.ipynb$/i.test(path)) throw new HttpError(400, 'Cells run in the desktop app on This computer, for a notebook in a folder you opened there.');
      if ([...kernels.values()].filter((k) => k.userId === client.user.id).length >= MAX_KERNELS) throw new HttpError(429, `At most ${MAX_KERNELS} notebook kernels at once. Close a notebook first.`);
      if (process.platform !== 'linux') throw new HttpError(400, NO_NET_HERE);
      const py = await findPython(file.root);
      const cwd = dirname(file.abs);
      // unshare --net: a network namespace of its own with no network devices, so cell code reaches nothing, not even this computer.
      const proc = spawn('unshare', ['--net', '--map-current-user', '--', py.cmd, BRIDGE, cwd], { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: true, env: { ...process.env, PYTHONUNBUFFERED: '1' } });
      const kernelId = newId('k_');
      const k = { kernelId, userId: client.user.id, client, proc, ended: false };
      let stderr = '';
      proc.stderr.on('data', (d) => { if (stderr.length < 8000) stderr += d; });
      const ready = new Promise((resolve, reject) => {
        const timer = setTimeout(() => { reject(new HttpError(504, 'The Python kernel took too long to start.')); end(k); }, START_MS);
        proc.on('error', (e) => { clearTimeout(timer); reject(new HttpError(400, e.code === 'ENOENT' ? NO_NET : e.message)); end(k); });
        proc.on('exit', (code) => {
          clearTimeout(timer);
          const why = /^unshare:/m.test(stderr) ? NO_NET : stderr.includes('No module named') ? MISSING : `The Python kernel stopped${code != null ? ` (exit ${code})` : ''}.${stderr ? ' ' + stderr.trim().split('\n').pop() : ''}`;
          reject(new HttpError(400, why));
          end(k, why);
        });
        createInterface({ input: proc.stdout }).on('line', (line) => {
          let m; try { m = JSON.parse(line); } catch { return; }
          if (m.ev === 'ready') { clearTimeout(timer); resolve(m); return; }
          if (m.ev === 'missing') { clearTimeout(timer); reject(new HttpError(400, MISSING)); end(k); return; }
          if (m.ev === 'dead') { clearTimeout(timer); reject(new HttpError(400, m.message)); end(k, m.message); return; }
          const base = { kernelId, cellId: m.id };
          if (m.ev === 'output') client.send({ t: 'nb.output', ...base, output: m.output });
          else if (m.ev === 'clear') client.send({ t: 'nb.clear', ...base, wait: !!m.wait });
          else if (m.ev === 'done') client.send({ t: 'nb.done', ...base, status: m.status, count: m.count ?? null });
          else if (m.ev === 'restarted') client.send({ t: 'nb.restarted', kernelId });
        });
      });
      kernels.set(kernelId, k);
      const info = await ready;
      return { kernelId, python: `${py.label} ${info.python}` };
    }

    ctx.hub.on('nb.', async (client, msg) => {
      switch (msg.t) {
        case 'nb.start': return start(client, str(msg.projectId, 'projectId', { max: 100 }), str(msg.path, 'path', { max: 1000 }));
        case 'nb.run': {
          const k = own(client, msg.kernelId);
          const cells = Array.isArray(msg.cells) ? msg.cells : [];
          if (!cells.length || cells.length > 10000) throw new HttpError(400, 'Send the cells to run.');
          for (const c of cells) if (typeof c?.code !== 'string' || c.code.length > MAX_CODE) throw new HttpError(400, 'A cell holds up to 1 MB of code.');
          send(k, { op: 'run', cells: cells.map((c) => ({ id: str(c.cellId, 'cellId', { max: 100 }), code: c.code })) });
          return {};
        }
        case 'nb.interrupt': send(own(client, msg.kernelId), { op: 'interrupt' }); return {};
        case 'nb.restart': send(own(client, msg.kernelId), { op: 'restart' }); return {};
        case 'nb.stop': {
          const k = own(client, msg.kernelId);
          send(k, { op: 'stop' });
          setTimeout(() => end(k), 3000).unref();
          return {};
        }
        default: throw new HttpError(400, `Unknown notebook message ${msg.t}`);
      }
    });
    ctx.hub.onClose((client) => { for (const k of [...kernels.values()]) if (k.client === client) end(k); });
  },
  close(ctx) {
    for (const k of [...(states.get(ctx)?.values() ?? [])]) { k.ended = true; try { process.kill(-k.proc.pid, 'SIGKILL'); } catch {} }
    states.delete(ctx);
  },
};
