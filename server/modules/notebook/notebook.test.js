import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, makeUser, wsClient } from '../../test/helpers.js';
import { MISSING } from './index.js';

// Test stand-ins for jupyter_client and ipykernel (test/fake): this machine has no ipykernel. The bridge, the messages,
// the folder rules and the network block are real.
const FAKE = fileURLToPath(new URL('./test/fake', import.meta.url));
const NO_IPYKERNEL = fileURLToPath(new URL('./test/no-ipykernel', import.meta.url));

async function setup(pythonPath) {
  process.env.PYTHONPATH = pythonPath;
  process.env.PYTHONDONTWRITEBYTECODE = '1'; // no __pycache__ beside the test stand-ins
  const h = await boot({ folderLocal: true });
  const { user, token } = makeUser(h.ctx.db);
  const dir = mkdtempSync(join(tmpdir(), 'kiln-nb-')); // left in the temp folder: this machine does not allow deleting from tests
  writeFileSync(join(dir, 'data.txt'), 'from the folder\n');
  writeFileSync(join(dir, 'a.ipynb'), JSON.stringify({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 }));
  const { projectId } = await h.ctx.services.folder.open(user, dir);
  const ws = wsClient(h.port, token);
  await ws.opened;
  const stop = async () => { ws.close(); await h.close(); };
  return { ...h, ws, projectId, dir, stop };
}

// Runs one cell and gathers what comes back until it is done.
async function runCell(ws, kernelId, cellId, code) {
  assert.equal((await ws.request({ t: 'nb.run', kernelId, cells: [{ cellId, code }] })).t, 'nb.run.ok');
  const got = [];
  for (;;) {
    const m = await ws.next((x) => x.kernelId === kernelId && x.cellId === cellId, 10000);
    if (m.t === 'nb.done') return { done: m, got };
    got.push(m);
  }
}

test('cells run in the folder, outputs come back as nbformat 4, and Run All stops after an error', async () => {
  const h = await setup(FAKE);
  try {
    const r = await h.ws.request({ t: 'nb.start', projectId: h.projectId, path: 'a.ipynb' });
    assert.equal(r.t, 'nb.start.ok', JSON.stringify(r));
    assert.match(r.python, /^Python \d+\.\d+\.\d+$/);
    const one = await runCell(h.ws, r.kernelId, 'c1', 'x = 41\nprint(open("data.txt").read().strip(), x + 1)');
    assert.deepEqual(one.got.map((m) => m.output), [{ output_type: 'stream', name: 'stdout', text: 'from the folder 42\n' }]);
    assert.deepEqual([one.done.status, one.done.count], ['ok', 1]);
    const pic = await runCell(h.ws, r.kernelId, 'c2', '# IMAGE');
    assert.equal(pic.got[0].output.output_type, 'display_data');
    assert.equal(pic.got[0].output.data['image/png'], 'iVBORw0KGgo=');
    // Run All: the cell after an error is not run.
    await h.ws.request({ t: 'nb.run', kernelId: r.kernelId, cells: [{ cellId: 'bad', code: 'raise ValueError("no")' }, { cellId: 'after', code: 'print("should not run")' }] });
    const bad = await h.ws.next((m) => m.t === 'nb.done' && m.cellId === 'bad', 10000);
    assert.equal(bad.status, 'error');
    const after = await h.ws.next((m) => m.t === 'nb.done' && m.cellId === 'after', 10000);
    assert.equal(after.status, 'aborted');
    // Restart forgets the variables.
    await h.ws.request({ t: 'nb.restart', kernelId: r.kernelId });
    await h.ws.next('nb.restarted', 10000);
    const gone = await runCell(h.ws, r.kernelId, 'c3', 'print(x)');
    assert.equal(gone.done.status, 'error');
  } finally { await h.stop(); }
});

test('cell code has no network, not even to this computer', async () => {
  const h = await setup(FAKE);
  const server = createServer((s) => s.end('hello'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const r = await h.ws.request({ t: 'nb.start', projectId: h.projectId, path: 'a.ipynb' });
    const port = server.address().port;
    const res = await runCell(h.ws, r.kernelId, 'net', `import socket\ns = socket.socket()\ns.settimeout(3)\ns.connect(("127.0.0.1", ${port}))\nprint("connected")`);
    assert.equal(res.done.status, 'error', 'the cell reached the network');
    assert.ok(!res.got.some((m) => m.output?.text?.includes('connected')));
  } finally { server.close(); await h.stop(); }
});

test('without ipykernel the notebook says which package to install; a file outside a folder does not start', async () => {
  const h = await setup(NO_IPYKERNEL);
  try {
    const r = await h.ws.request({ t: 'nb.start', projectId: h.projectId, path: 'a.ipynb' });
    assert.equal(r.t, 'nb.start.error');
    assert.equal(r.error, MISSING);
    assert.match(r.error, /sudo pacman -S python-ipykernel/);
    const outside = await h.ws.request({ t: 'nb.start', projectId: h.projectId, path: '../a.ipynb' });
    assert.equal(outside.t, 'nb.start.error');
    const notNb = await h.ws.request({ t: 'nb.start', projectId: h.projectId, path: 'data.txt' });
    assert.match(notNb.error, /This computer/);
  } finally { await h.stop(); }
});
