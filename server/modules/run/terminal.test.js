import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember, wsClient } from '../../test/helpers.js';

const FILES = {
  'main.py': 'print("hello kiln")\n',
  'src/util.py': 'X = 1\n',
  'README.md': '# demo\n',
};

async function setup(files = FILES) {
  const t = await boot();
  const owner = makeUser(t.ctx.db, 'Owner');
  const projectId = makeProject(t.ctx.db, owner.user.id);
  t.ctx.services.sync = { getProjectFiles: async () => new Map(Object.entries(files)) };
  return { t, owner, projectId };
}

// Socket that records term.output per terminal from connect, so output sent before a test attaches is not lost.
function connect(port, token) {
  const c = wsClient(port, token);
  c.screens = new Map();
  c.ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.t === 'term.output') c.screens.set(m.termId, (c.screens.get(m.termId) ?? '') + m.data);
  });
  return c;
}

// Everything the terminal has printed so far.
const screen = (c, termId) => () => c.screens.get(termId) ?? '';

async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

// Types into the terminal and waits until the screen shows `expect` after the text typed so far.
async function type(c, termId, data, screenText, expect, ms) {
  const before = screenText().length;
  c.send({ t: 'term.input', termId, data });
  await until(() => screenText().slice(before).includes(expect), ms);
}

test('ls lists the project files and tree shows the folders', async () => {
  const { t, owner, projectId } = await setup();
  try {
    const c = connect(t.port, owner.token); await c.opened;
    const { termId } = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
    const text = screen(c, termId);
    await until(() => text().includes('kiln:/project$ '));
    await type(c, termId, 'ls\r', text, 'README.md  main.py  src/', 5000);
    await type(c, termId, 'ls src\r', text, 'util.py', 5000);
    await type(c, termId, 'tree\r', text, '  util.py', 5000);
    assert.ok(text().includes('src/'));
    c.close();
  } finally { await t.close(); }
});

test('run main.py streams the program output and its exit status', async () => {
  const { t, owner, projectId } = await setup();
  try {
    const c = connect(t.port, owner.token); await c.opened;
    const { termId } = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
    const text = screen(c, termId);
    await until(() => text().includes('kiln:/project$ '));
    await type(c, termId, 'run main.py\r', text, '[exit 0', 15000);
    assert.ok(text().includes('hello kiln'));
    c.close();
  } finally { await t.close(); }
});

test('an unknown command explains itself, and cat prints a file', async () => {
  const { t, owner, projectId } = await setup();
  try {
    const c = connect(t.port, owner.token); await c.opened;
    const { termId } = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
    const text = screen(c, termId);
    await until(() => text().includes('kiln:/project$ '));
    await type(c, termId, 'frobnicate\r', text, 'kiln: frobnicate: command not found', 5000);
    await type(c, termId, 'cat README.md\r', text, '# demo', 5000);
    await type(c, termId, 'cat nope.txt\r', text, 'nope.txt: No such file', 5000);
    c.close();
  } finally { await t.close(); }
});

test('Ctrl+C clears the typed line and up arrow recalls history', async () => {
  const { t, owner, projectId } = await setup();
  try {
    const c = connect(t.port, owner.token); await c.opened;
    const { termId } = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
    const text = screen(c, termId);
    await until(() => text().includes('kiln:/project$ '));
    await type(c, termId, 'abc', text, 'abc', 5000);
    await type(c, termId, '\x03', text, '^C', 5000);
    await type(c, termId, 'ls\r', text, 'main.py', 5000);
    assert.ok(!text().includes('abc: command not found'));
    const listings = () => text().split('README.md  main.py  src/').length - 1;
    const before = listings();
    await type(c, termId, '\x1b[A\r', text, 'README.md  main.py  src/', 5000);
    assert.equal(listings(), before + 1);
    c.close();
  } finally { await t.close(); }
});

test('Ctrl+C stops a running program and keystrokes feed its stdin', async () => {
  const { t, owner, projectId } = await setup({
    'slow.py': 'import time\ntime.sleep(30)\n',
    'ask.py': 'name = input("name? ")\nprint("hi " + name)\n',
  });
  try {
    const c = connect(t.port, owner.token); await c.opened;
    const { termId } = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
    const text = screen(c, termId);
    await until(() => text().includes('kiln:/project$ '));
    c.send({ t: 'term.input', termId, data: 'run slow.py\r' });
    await type(c, termId, '\x03', text, '[stopped', 5000);

    await type(c, termId, 'run ask.py\r', text, 'name?', 15000);
    await type(c, termId, 'kiln\r', text, 'hi kiln', 15000);
    await until(() => text().includes('[exit 0'), 5000);
    c.close();
  } finally { await t.close(); }
});

test('exit closes the terminal; at most 2 per user; viewers cannot open one', async () => {
  const { t, owner, projectId } = await setup();
  try {
    const viewer = makeUser(t.ctx.db, 'Viewer');
    addMember(t.ctx.db, projectId, viewer.user.id, 'Viewer');
    const v = connect(t.port, viewer.token); await v.opened;
    assert.equal((await v.request({ t: 'term.open', projectId, cols: 80, rows: 24 })).status, 403);

    const c = connect(t.port, owner.token); await c.opened;
    const first = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
    const second = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
    assert.equal(first.t, 'term.open.ok');
    assert.equal(second.t, 'term.open.ok');
    assert.equal((await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 })).status, 429);

    const text = screen(c, first.termId);
    await until(() => text().includes('kiln:/project$ '));
    c.send({ t: 'term.input', termId: first.termId, data: 'exit\r' });
    const ended = await c.next((m) => m.t === 'term.exit' && m.termId === first.termId);
    assert.equal(ended.code, 0);
    assert.equal((await c.request({ t: 'term.input', termId: first.termId, data: 'ls\r' })).status, 404);
    assert.equal((await c.request({ t: 'term.resize', termId: second.termId, cols: 0, rows: 24 })).status, 400);
    assert.equal((await c.request({ t: 'term.close', termId: second.termId })).t, 'term.close.ok');
    c.close(); v.close();
  } finally { await t.close(); }
});

test('a member demoted below Editor or removed loses the open terminal', async () => {
  const { t, owner, projectId } = await setup();
  try {
    const editor = makeUser(t.ctx.db, 'Editor');
    addMember(t.ctx.db, projectId, editor.user.id, 'Editor');
    const c = connect(t.port, editor.token); await c.opened;
    const open = async () => {
      const { termId } = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
      await until(() => screen(c, termId)().includes('kiln:/project$ '));
      return termId;
    };
    const patch = (role) => t.api('PATCH', `/api/projects/${projectId}/members/${editor.user.id}`, { role }, owner.token);
    const remove = () => t.api('DELETE', `/api/projects/${projectId}/members/${editor.user.id}`, undefined, owner.token);

    const demoted = await open();
    assert.equal((await patch('Viewer')).status, 200);
    assert.equal((await c.next((m) => m.t === 'term.exit' && m.termId === demoted)).code, 1);
    assert.equal((await c.request({ t: 'term.input', termId: demoted, data: 'ls\r' })).status, 404);

    assert.equal((await patch('Editor')).status, 200);
    const removed = await open();
    assert.equal((await remove()).status, 200);
    assert.equal((await c.next((m) => m.t === 'term.exit' && m.termId === removed)).code, 1);
    assert.equal((await c.request({ t: 'term.input', termId: removed, data: 'ls\r' })).status, 404);
    c.close();
  } finally { await t.close(); }
});
