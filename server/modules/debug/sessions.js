// Debug sessions behind one interface, so the page sees Python and Node.js the same way:
//   start(), setBreakpoints(abs, lines) -> lines, step('continue' | 'next' | 'stepIn' | 'stepOut' | 'pause'),
//   scopes(frameId) -> [{ name, ref }], variables(ref) -> [{ name, value, type, ref }], evaluate(expression, frameId), stop()
// hooks: stopped({ reason, frames, text }), continued(), output(category, text), ended({ code, message })
// A frame is { id, name, path (absolute, or null when not a file), line, column }.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { dapClient } from './dap.js';

export const NO_DEBUGPY = 'Debugging Python needs the package debugpy, which is not installed. On KilnOS: sudo pacman -S python-debugpy. In a virtual environment (.venv): pip install debugpy.';
export const NO_NODE = 'Debugging JavaScript needs Node.js, which is not installed. On KilnOS: sudo pacman -S nodejs.';
const START_MS = 30_000;

// The adapter or program and everything it started. Windows has no process groups to signal (process.kill(-pid) throws
// there and nothing stopped), so the tree is ended with taskkill. Children are not detached on Windows: a detached
// console program gets no console, and the program debugpy starts would then open a console window of its own.
const WIN = process.platform === 'win32';
const SPAWN_OPTS = { stdio: ['pipe', 'pipe', 'pipe'], detached: !WIN, windowsHide: true };
const killGroup = (proc) => {
  if (proc.pid === undefined) return;
  if (WIN) { spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }).on('error', () => {}); return; }
  try { process.kill(-proc.pid, 'SIGKILL'); } catch {}
};
const withTimeout = (p, ms, message) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms).unref())]);

// ---------- Python: debugpy's own adapter, spoken to over stdio (as VS Code does) ----------
export function pythonSession({ python, root, program, args = [], breakpoints, hooks }) {
  const proc = spawn(python, ['-m', 'debugpy.adapter'], { cwd: root, ...SPAWN_OPTS });
  let stderr = '', threadId = null, ended = false, exitCode = null, onInitialized;
  const initialized = new Promise((r) => { onInitialized = r; });
  proc.stderr.on('data', (d) => { if (stderr.length < 8000) stderr += d; });
  const end = (message) => { if (ended) return; ended = true; killGroup(proc); hooks.ended({ code: exitCode, message }); };
  const dap = dapClient(proc.stdout, proc.stdin, async (event, body) => {
    if (event === 'initialized') onInitialized();
    else if (event === 'output' && ['stdout', 'stderr', 'console', 'important'].includes(body.category ?? 'console')) hooks.output(body.category ?? 'console', body.output ?? '');
    else if (event === 'stopped') {
      threadId = body.threadId ?? threadId;
      const st = await dap.request('stackTrace', { threadId, startFrame: 0, levels: 100 }).catch(() => ({ stackFrames: [] }));
      hooks.stopped({ reason: body.reason ?? 'pause', text: body.text ?? body.description ?? '', frames: st.stackFrames.map((f) => ({ id: f.id, name: f.name, path: f.source?.path ?? null, line: f.line, column: f.column })) });
    } else if (event === 'continued') hooks.continued();
    else if (event === 'exited') exitCode = body.exitCode ?? null;
    else if (event === 'terminated') end();
  });
  proc.on('error', (e) => { dap.fail(e.message); end(e.code === 'ENOENT' ? `Python was not found (${python}).` : e.message); });
  proc.on('close', () => { // after its output is read, so stderr is complete
    const message = /No module named '?debugpy/.test(stderr) ? NO_DEBUGPY : null;
    dap.fail(message ?? 'The Python debugger stopped.');
    end(message);
  });
  const own = (abs, lines) => dap.request('setBreakpoints', { source: { path: abs }, breakpoints: lines.map((line) => ({ line })) })
    .then((r) => (r.breakpoints ?? []).map((b, i) => b.line ?? lines[i]));
  return {
    kind: 'python',
    async start() {
      await withTimeout(dap.request('initialize', { clientID: 'kiln', clientName: 'Kiln', adapterID: 'debugpy', linesStartAt1: true, columnsStartAt1: true, pathFormat: 'path', supportsVariableType: true, supportsRunInTerminalRequest: false }), START_MS, 'The Python debugger did not answer.')
        .catch((e) => { throw new Error(/No module named '?debugpy/.test(stderr) ? NO_DEBUGPY : e.message); });
      // The launch answer comes after configurationDone, so it is awaited last (waiting first would stall).
      const launched = dap.request('launch', { name: 'Kiln', type: 'python', request: 'launch', program, args, cwd: root, console: 'internalConsole', justMyCode: true, stopOnEntry: false, redirectOutput: true });
      await withTimeout(initialized, START_MS, 'The Python debugger did not start the program.');
      for (const [abs, lines] of breakpoints) await own(abs, lines).catch(() => {});
      await dap.request('setExceptionBreakpoints', { filters: ['uncaught'] }).catch(() => {});
      await dap.request('configurationDone');
      await launched;
    },
    setBreakpoints: own,
    async step(action) { await dap.request(action, { threadId: threadId ?? 1 }); },
    async scopes(frameId) { return ((await dap.request('scopes', { frameId })).scopes ?? []).map((s) => ({ name: s.name, ref: s.variablesReference })); },
    async variables(ref) {
      return ((await dap.request('variables', { variablesReference: ref })).variables ?? [])
        .map((v) => ({ name: v.name, value: v.value, type: v.type ?? '', ref: v.variablesReference ?? 0 }));
    },
    async evaluate(expression, frameId) {
      const r = await dap.request('evaluate', { expression, frameId: frameId ?? undefined, context: 'repl' });
      return { value: r.result, ref: r.variablesReference ?? 0 };
    },
    stop() {
      if (ended) return;
      dap.request('disconnect', { terminateDebuggee: true }).catch(() => {});
      setTimeout(() => end(), 1500).unref();
    },
  };
}

// ---------- Node.js: the inspector protocol (node --inspect-brk), read here into the same shape ----------
const NODE_NOISE = /^(Debugger listening on |Debugger attached\.|For help, see: |Waiting for the debugger to disconnect)/;
const scopeName = (t) => ({ local: 'Local', closure: 'Closure', block: 'Block', script: 'Script', module: 'Module', global: 'Global', catch: 'Catch', with: 'With', eval: 'Eval' })[t] ?? t;
function describe(v) {
  if (!v) return 'undefined';
  if (v.type === 'string') return JSON.stringify(v.value);
  if (v.type === 'undefined') return 'undefined';
  if (v.subtype === 'null') return 'null';
  if ('value' in v && v.type !== 'object') return String(v.value);
  if (v.unserializableValue) return v.unserializableValue;
  return v.description ?? v.type;
}

export function nodeSession({ node = 'node', root, program, args = [], breakpoints, hooks }) {
  // publish-uid=stderr: the socket's secret address is printed to Kiln only, not served to anyone who asks the port.
  const proc = spawn(node, ['--inspect-brk=127.0.0.1:0', '--inspect-publish-uid=stderr', program, ...args], { cwd: root, ...SPAWN_OPTS });
  proc.stdin.end();
  let ws = null, seq = 0, ended = false, exitCode = null, frames = [], first = true;
  const pending = new Map(), refs = new Map(), bpIds = new Map(); // bpIds: abs -> breakpoint ids
  const scripts = new Map(); // scriptId -> url (a call frame's own url is empty in newer Node)
  const ref = (objectId) => { refs.set(refs.size + 1, objectId); return refs.size; };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (!ws || ws.readyState !== 1) return reject(new Error('The program is not running.'));
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const end = (message) => {
    if (ended) return;
    ended = true;
    ws?.close();
    killGroup(proc);
    for (const p of pending.values()) p.reject(new Error('The program ended.'));
    hooks.ended({ code: exitCode, message });
  };
  let listening;
  const url = new Promise((resolve, reject) => { listening = { resolve, reject }; });
  createInterface({ input: proc.stderr }).on('line', (line) => {
    const m = /^Debugger listening on (ws:\/\/\S+)/.exec(line);
    if (m) return listening.resolve(m[1]);
    if (/^Waiting for the debugger to disconnect/.test(line)) return ws?.close(); // the program is done
    if (!NODE_NOISE.test(line)) hooks.output('stderr', line + '\n');
  });
  proc.stdout.on('data', (d) => hooks.output('stdout', d.toString()));
  proc.on('error', (e) => { listening.reject(new Error(e.code === 'ENOENT' ? NO_NODE : e.message)); end(e.code === 'ENOENT' ? NO_NODE : e.message); });
  proc.on('exit', (code) => { exitCode = code; listening.reject(new Error('The program ended before the debugger could start.')); end(); });

  const fileOf = (u) => { try { return u.startsWith('file:') ? fileURLToPath(u) : null; } catch { return null; } };
  async function onMessage(m) {
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      return m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result ?? {});
    }
    if (m.method === 'Debugger.scriptParsed') { if (m.params.url) scripts.set(m.params.scriptId, m.params.url); return; }
    if (m.method === 'Debugger.paused') {
      // --inspect-brk stops before the first line; go on to the first breakpoint, as VS Code does.
      if (first && m.params.reason === 'Break on start') { first = false; send('Debugger.resume').catch(() => {}); return; }
      first = false;
      frames = m.params.callFrames;
      refs.clear();
      const reason = m.params.reason === 'exception' || m.params.reason === 'promiseRejection' ? 'exception' : m.params.hitBreakpoints?.length ? 'breakpoint' : 'step';
      hooks.stopped({
        reason, text: reason === 'exception' ? describe(m.params.data) : '',
        frames: frames.map((f, i) => ({ id: i, name: f.functionName || '(anonymous)', path: fileOf(f.url || scripts.get(f.location.scriptId) || ''), line: f.location.lineNumber + 1, column: (f.location.columnNumber ?? 0) + 1 })),
      });
    } else if (m.method === 'Debugger.resumed') { if (!first) hooks.continued(); }
  }

  async function own(abs, lines) {
    for (const id of bpIds.get(abs) ?? []) await send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => {});
    const ids = [], out = [];
    for (const line of lines) {
      const r = await send('Debugger.setBreakpointByUrl', { lineNumber: line - 1, url: pathToFileURL(abs).href }).catch(() => null);
      if (r) ids.push(r.breakpointId);
      out.push(r?.locations?.[0] ? r.locations[0].lineNumber + 1 : line);
    }
    bpIds.set(abs, ids);
    return out;
  }

  return {
    kind: 'node',
    async start() {
      const u = await withTimeout(url, START_MS, 'Node.js did not start its debugger.');
      ws = new WebSocket(u, { perMessageDeflate: false });
      await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
      ws.on('message', (d) => { let m; try { m = JSON.parse(d.toString()); } catch { return; } onMessage(m).catch(() => {}); });
      ws.on('close', () => { if (!ended) setTimeout(() => end(), 2000).unref(); });
      await send('Runtime.enable');
      await send('Debugger.enable');
      await send('Debugger.setPauseOnExceptions', { state: 'uncaught' });
      for (const [abs, lines] of breakpoints) await own(abs, lines);
      await send('Runtime.runIfWaitingForDebugger');
    },
    setBreakpoints: own,
    async step(action) {
      const method = { continue: 'Debugger.resume', next: 'Debugger.stepOver', stepIn: 'Debugger.stepInto', stepOut: 'Debugger.stepOut', pause: 'Debugger.pause' }[action];
      await send(method);
    },
    async scopes(frameId) {
      const f = frames[frameId];
      if (!f) return [];
      return f.scopeChain.map((s) => ({ name: scopeName(s.type), ref: ref(s.object.objectId), expensive: s.type === 'global' }));
    },
    async variables(r) {
      const objectId = refs.get(r);
      if (!objectId) return [];
      const { result = [] } = await send('Runtime.getProperties', { objectId, ownProperties: true, generatePreview: false });
      return result.filter((p) => p.value && p.enumerable !== false).slice(0, 500).map((p) => ({
        name: p.name, value: describe(p.value), type: p.value.subtype ?? p.value.type,
        ref: p.value.type === 'object' && p.value.objectId && p.value.subtype !== 'null' ? ref(p.value.objectId) : 0,
      }));
    },
    async evaluate(expression, frameId) {
      const f = frames[frameId ?? 0];
      const r = f ? await send('Debugger.evaluateOnCallFrame', { callFrameId: f.callFrameId, expression, generatePreview: false })
        : await send('Runtime.evaluate', { expression, generatePreview: false });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] ?? r.exceptionDetails.text);
      return { value: describe(r.result), ref: r.result.type === 'object' && r.result.objectId ? ref(r.result.objectId) : 0 };
    },
    stop() { end(); },
  };
}
