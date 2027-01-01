// Module: debug. Run and Debug for a Python or JavaScript file of a folder on This computer: Python through debugpy
// (the Debug Adapter Protocol), Node.js through its inspector. A session belongs to the socket that started it.
// Paths the page sends and gets are relative to the folder; files outside it show by name only.
//   debug.start { projectId, path, args?, breakpoints: { path: [line] } } -> { sessionId, kind }
//   debug.breakpoints { sessionId, path, lines } -> { lines }   debug.step { sessionId, action }   debug.stop { sessionId }
//   debug.scopes { sessionId, frameId } -> { scopes }   debug.variables { sessionId, ref } -> { variables }
//   debug.evaluate { sessionId, expression, frameId? } -> { value, ref }
//   pushed: debug.stopped { sessionId, reason, text, frames }  debug.continued  debug.output { category, text }  debug.ended { code, message }
import { isAbsolute, join, relative, sep } from 'node:path';
import { HttpError, str } from '../../lib/http.js';
import { requireRole, newId } from '../../lib/access.js';
import { legal } from '../../lib/project-files.js';
import { findPython } from '../notebook/python.js';
import { nodeSession, pythonSession } from './sessions.js';

const MAX_SESSIONS = 2; // per user
const ACTIONS = ['continue', 'next', 'stepIn', 'stepOut', 'pause'];
export const kindOf = (path) => (/\.py$/i.test(path) ? 'python' : /\.(js|mjs|cjs)$/i.test(path) ? 'node' : null);
const lines = (v) => (Array.isArray(v) ? [...new Set(v.filter((n) => Number.isInteger(n) && n > 0 && n < 1e7))].slice(0, 1000) : []);

const states = new WeakMap();

export default {
  name: 'debug',
  migrations: [],
  init(ctx) {
    const sessions = new Map(); // sessionId -> { id, userId, client, root, impl }
    states.set(ctx, sessions);
    const own = (client, id) => {
      const s = sessions.get(id);
      if (!s || s.userId !== client.user.id) throw new HttpError(404, 'That debug session has ended.');
      return s;
    };
    const relOf = (root, abs) => {
      if (!abs) return null;
      const r = relative(root, abs);
      return r && !r.startsWith('..') && !isAbsolute(r) ? r.split(sep).join('/') : null;
    };
    const absOf = (root, rel) => (typeof rel === 'string' && legal(rel) ? join(root, ...rel.split('/')) : null);

    async function start(client, msg) {
      const projectId = str(msg.projectId, 'projectId', { max: 100 });
      const path = str(msg.path, 'path', { max: 1000 });
      requireRole(ctx.db, projectId, client.user.id, 'Editor');
      const kind = kindOf(path);
      if (!kind) throw new HttpError(400, 'Kiln debugs Python and JavaScript files. Use Run Without Debugging (Ctrl+F5) for other languages.');
      await ctx.services.folder?.saveNow(projectId).catch(() => {}); // the program reads the text on disk: write the latest first
      const file = await ctx.services.folder?.localFile(projectId, path);
      if (!file) throw new HttpError(400, 'Run and Debug works in the desktop app on This computer, for a file in a folder you opened there.');
      if ([...sessions.values()].filter((s) => s.userId === client.user.id).length >= MAX_SESSIONS) throw new HttpError(429, 'Two programs are being debugged already. Stop one first.');
      const breakpoints = new Map();
      for (const [rel, ls] of Object.entries(msg.breakpoints ?? {}).slice(0, 500)) {
        const abs = absOf(file.root, rel);
        if (abs && lines(ls).length) breakpoints.set(abs, lines(ls));
      }
      const args = Array.isArray(msg.args) ? msg.args.filter((a) => typeof a === 'string').slice(0, 100) : [];
      const id = newId('d_');
      const push = (t, body) => client.send({ t, sessionId: id, ...body });
      const hooks = {
        stopped: (r) => push('debug.stopped', { reason: r.reason, text: r.text, frames: r.frames.map((f) => ({ ...f, path: relOf(file.root, f.path) })) }),
        continued: () => push('debug.continued', {}),
        output: (category, text) => push('debug.output', { category, text: String(text).slice(0, 100_000) }),
        ended: (r) => { sessions.delete(id); push('debug.ended', { code: r.code ?? null, message: r.message ?? null }); },
      };
      const opts = { root: file.root, program: file.abs, args, breakpoints, hooks };
      const impl = kind === 'python' ? pythonSession({ ...opts, python: (await findPython(file.root)).cmd }) : nodeSession(opts);
      const s = { id, userId: client.user.id, client, root: file.root, impl };
      sessions.set(id, s);
      try { await impl.start(); } catch (e) { impl.stop(); sessions.delete(id); throw new HttpError(400, e.message); }
      return { sessionId: id, kind };
    }

    ctx.hub.on('debug.', async (client, msg) => {
      if (msg.t === 'debug.start') return start(client, msg);
      const s = own(client, msg.sessionId);
      const run = async (fn) => { try { return await fn(); } catch (e) { throw new HttpError(400, e.message); } };
      switch (msg.t) {
        case 'debug.breakpoints': {
          const abs = absOf(s.root, msg.path);
          if (!abs) throw new HttpError(400, 'Not a file in this folder.');
          return { lines: await run(() => s.impl.setBreakpoints(abs, lines(msg.lines))) };
        }
        case 'debug.step':
          if (!ACTIONS.includes(msg.action)) throw new HttpError(400, 'Unknown step.');
          await run(() => s.impl.step(msg.action));
          return {};
        case 'debug.scopes': return { scopes: await run(() => s.impl.scopes(Number(msg.frameId))) };
        case 'debug.variables': return { variables: await run(() => s.impl.variables(Number(msg.ref))) };
        case 'debug.evaluate': {
          const expression = str(msg.expression, 'expression', { max: 10_000 });
          return run(() => s.impl.evaluate(expression, msg.frameId == null ? null : Number(msg.frameId)));
        }
        case 'debug.stop': s.impl.stop(); return {};
        default: throw new HttpError(400, `Unknown debug message ${msg.t}`);
      }
    });
    ctx.hub.onClose((client) => { for (const s of [...sessions.values()]) if (s.client === client) s.impl.stop(); });
  },
  close(ctx) {
    for (const s of [...(states.get(ctx)?.values() ?? [])]) s.impl.stop();
    states.delete(ctx);
  },
};
