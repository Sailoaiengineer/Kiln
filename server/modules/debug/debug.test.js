import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, makeUser, wsClient } from '../../test/helpers.js';
import { NO_DEBUGPY } from './sessions.js';

const FAKE_DEBUGPY = fileURLToPath(new URL('./test/fake-debugpy.mjs', import.meta.url));

// A folder on This computer with files; temp folders stay (this machine does not allow deleting from tests).
async function setup(files) {
  const h = await boot({ folderLocal: true });
  const { user, token } = makeUser(h.ctx.db);
  const dir = mkdtempSync(join(tmpdir(), 'kiln-debug-'));
  for (const [rel, text] of Object.entries(files)) { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), text); }
  const { projectId } = await h.ctx.services.folder.open(user, dir);
  const ws = wsClient(h.port, token);
  await ws.opened;
  return { ...h, ws, projectId, dir, stop: async () => { ws.close(); await h.close(); } };
}

test('Node.js: stops at a breakpoint, shows variables, evaluates, continues to the end with the output', async () => {
  const h = await setup({ 'src/app.js': 'let total = 0;\nfor (let i = 1; i <= 3; i++) {\n  total += i;\n}\nconsole.log("total", total);\n' });
  try {
    const r = await h.ws.request({ t: 'debug.start', projectId: h.projectId, path: 'src/app.js', breakpoints: { 'src/app.js': [5] } });
    assert.equal(r.t, 'debug.start.ok', JSON.stringify(r));
    assert.equal(r.kind, 'node');
    const stop = await h.ws.next('debug.stopped', 10000);
    assert.equal(stop.reason, 'breakpoint');
    assert.deepEqual([stop.frames[0].path, stop.frames[0].line], ['src/app.js', 5]);
    const { scopes } = await h.ws.request({ t: 'debug.scopes', sessionId: r.sessionId, frameId: stop.frames[0].id });
    const local = scopes.find((s) => s.name === 'Local');
    const { variables } = await h.ws.request({ t: 'debug.variables', sessionId: r.sessionId, ref: local.ref });
    assert.equal(variables.find((v) => v.name === 'total')?.value, '6');
    assert.equal((await h.ws.request({ t: 'debug.evaluate', sessionId: r.sessionId, expression: 'total * 2', frameId: stop.frames[0].id })).value, '12');
    assert.equal((await h.ws.request({ t: 'debug.evaluate', sessionId: r.sessionId, expression: 'nope.x', frameId: 0 })).t, 'debug.evaluate.error');
    await h.ws.request({ t: 'debug.step', sessionId: r.sessionId, action: 'continue' });
    const out = await h.ws.next((m) => m.t === 'debug.output' && m.text.includes('total'), 10000);
    assert.equal(out.text, 'total 6\n');
    const ended = await h.ws.next('debug.ended', 10000);
    assert.equal(ended.code, 0);
  } finally { await h.stop(); }
});

test('Node.js: step over goes line by line, and a breakpoint added while running is used', async () => {
  const h = await setup({ 'b.js': 'function f(n) {\n  const twice = n * 2;\n  return twice;\n}\nconst a = f(1);\nconst b = f(2);\nconsole.log(a + b);\nconsole.log("end");\n' });
  try {
    const r = await h.ws.request({ t: 'debug.start', projectId: h.projectId, path: 'b.js', breakpoints: { 'b.js': [5] } });
    assert.equal((await h.ws.next('debug.stopped', 10000)).frames[0].line, 5);
    await h.ws.request({ t: 'debug.step', sessionId: r.sessionId, action: 'next' });
    assert.equal((await h.ws.next('debug.stopped', 10000)).frames[0].line, 6);
    await h.ws.request({ t: 'debug.step', sessionId: r.sessionId, action: 'stepIn' });
    const inside = await h.ws.next('debug.stopped', 10000);
    assert.deepEqual([inside.frames[0].name, inside.frames[0].line], ['f', 2]);
    await h.ws.request({ t: 'debug.step', sessionId: r.sessionId, action: 'stepOut' });
    const back = await h.ws.next('debug.stopped', 10000);
    assert.notEqual(back.frames[0].name, 'f', 'step out leaves f');
    assert.deepEqual((await h.ws.request({ t: 'debug.breakpoints', sessionId: r.sessionId, path: 'b.js', lines: [8] })).lines, [8]);
    await h.ws.request({ t: 'debug.step', sessionId: r.sessionId, action: 'continue' });
    assert.equal((await h.ws.next('debug.stopped', 10000)).frames[0].line, 8);
    await h.ws.request({ t: 'debug.stop', sessionId: r.sessionId });
    await h.ws.next('debug.ended', 10000);
  } finally { await h.stop(); }
});

test('Python through the Debug Adapter Protocol (debugpy stand-in): breakpoints, stop, variables, evaluate, continue', { skip: process.platform === 'win32' && 'the stand-in is a script with a shebang in .venv/bin; Windows venvs use Scripts\\python.exe' }, async () => {
  const h = await setup({ 'main.py': 'x = 41\nprint(x + 1)\n' });
  try {
    mkdirSync(join(h.dir, '.venv', 'bin'), { recursive: true });
    copyFileSync(FAKE_DEBUGPY, join(h.dir, '.venv', 'bin', 'python')); // the folder's own Python is used first
    chmodSync(join(h.dir, '.venv', 'bin', 'python'), 0o755);
    const r = await h.ws.request({ t: 'debug.start', projectId: h.projectId, path: 'main.py', breakpoints: { 'main.py': [2] } });
    assert.equal(r.t, 'debug.start.ok', JSON.stringify(r));
    assert.equal(r.kind, 'python');
    assert.equal((await h.ws.next('debug.output', 5000)).text, 'before\n');
    const stop = await h.ws.next('debug.stopped', 5000);
    assert.deepEqual([stop.reason, stop.frames[0].path, stop.frames[0].line], ['breakpoint', 'main.py', 2]);
    const { scopes } = await h.ws.request({ t: 'debug.scopes', sessionId: r.sessionId, frameId: 1 });
    assert.deepEqual((await h.ws.request({ t: 'debug.variables', sessionId: r.sessionId, ref: scopes[0].ref })).variables, [{ name: 'x', value: '41', type: 'int', ref: 0 }]);
    assert.equal((await h.ws.request({ t: 'debug.evaluate', sessionId: r.sessionId, expression: 'x + 1', frameId: 1 })).value, '42');
    await h.ws.request({ t: 'debug.step', sessionId: r.sessionId, action: 'continue' }); // uses the thread that stopped
    assert.equal((await h.ws.next((m) => m.t === 'debug.output' && m.text === 'after\n', 5000)).text, 'after\n');
    assert.equal((await h.ws.next('debug.ended', 5000)).code, 0);
  } finally { await h.stop(); }
});

test('without debugpy, Python debugging says what to install; other files and paths are refused plainly', async () => {
  const h = await setup({ 'main.py': 'print(1)\n', 'page.html': '<p>x</p>\n' });
  try {
    const r = await h.ws.request({ t: 'debug.start', projectId: h.projectId, path: 'main.py', breakpoints: {} });
    assert.equal(r.t, 'debug.start.error');
    assert.equal(r.error, NO_DEBUGPY);
    assert.match((await h.ws.request({ t: 'debug.start', projectId: h.projectId, path: 'page.html' })).error, /Python and JavaScript/);
    assert.match((await h.ws.request({ t: 'debug.start', projectId: h.projectId, path: 'missing.js' })).error, /This computer/);
    assert.equal((await h.ws.request({ t: 'debug.step', sessionId: 'd_nope', action: 'next' })).t, 'debug.step.error');
  } finally { await h.stop(); }
});
