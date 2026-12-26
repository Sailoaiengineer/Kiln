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

// ---------- shared terminals ----------

// Owner's terminal is open; an Editor, a Viewer and a non-member exist. Owner socket is `o`, share(mode) sets the mode.
async function sharing(files) {
  const s = await setup(files);
  const { t, owner, projectId } = s;
  const editor = makeUser(t.ctx.db, 'Edith');
  addMember(t.ctx.db, projectId, editor.user.id, 'Editor');
  const viewer = makeUser(t.ctx.db, 'Vic');
  addMember(t.ctx.db, projectId, viewer.user.id, 'Viewer');
  const stranger = makeUser(t.ctx.db, 'Stan');
  const o = connect(t.port, owner.token); await o.opened;
  const termId = await openTerm(o, projectId);
  const share = (mode) => o.request({ t: 'term.share', termId, mode });
  return { ...s, editor, viewer, stranger, o, termId, share };
}

async function openTerm(c, projectId) {
  const { termId } = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
  await until(() => screen(c, termId)().includes('kiln:/project$ '));
  return termId;
}

// A member socket that has joined the project, so project pushes (term.shared) reach it.
async function join(port, user, projectId) {
  const c = connect(port, user.token); await c.opened;
  await c.request({ t: 'presence.join', projectId });
  return c;
}

const patchRole = (t, projectId, owner, user, role) => t.api('PATCH', `/api/projects/${projectId}/members/${user.user.id}`, { role }, owner.token);
const removeMember = (t, projectId, owner, user) => t.api('DELETE', `/api/projects/${projectId}/members/${user.user.id}`, undefined, owner.token);

test('soloHostRuns refuses sharing a terminal when the process sandbox has no isolation', async () => {
  const t = await boot({ soloHostRuns: true });
  try {
    const owner = makeUser(t.ctx.db, 'Owner');
    const projectId = makeProject(t.ctx.db, owner.user.id);
    t.ctx.services.sync = { getProjectFiles: async () => new Map(Object.entries(FILES)) };
    const c = connect(t.port, owner.token); await c.opened;
    const { termId } = await c.request({ t: 'term.open', projectId, cols: 80, rows: 24 });
    const denied = await c.request({ t: 'term.share', termId, mode: 'view' });
    assert.equal(denied.status, 403);
    assert.match(denied.error, /isolated sandbox/);
    assert.equal((await c.request({ t: 'term.share', termId, mode: 'off' })).t, 'term.share.ok');
    c.close();
  } finally { await t.close(); }
});

test('soloHostRuns refuses a terminal for a second local account, even in a project it owns', async () => {
  const t = await boot({ soloHostRuns: true });
  try {
    const host = makeUser(t.ctx.db, 'Host');
    const hostProject = makeProject(t.ctx.db, host.user.id, 'host-term');
    const other = makeUser(t.ctx.db, 'Other');
    const otherProject = makeProject(t.ctx.db, other.user.id, 'theirs');
    t.ctx.services.sync = { getProjectFiles: async () => new Map(Object.entries(FILES)) };
    const hostWs = connect(t.port, host.token); await hostWs.opened;
    const otherWs = connect(t.port, other.token); await otherWs.opened;
    const opened = await hostWs.request({ t: 'term.open', projectId: hostProject, cols: 80, rows: 24 });
    assert.equal(opened.t, 'term.open.ok');
    const denied = await otherWs.request({ t: 'term.open', projectId: otherProject, cols: 80, rows: 24 });
    assert.equal(denied.status, 403);
    assert.match(denied.error, /this computer's account/);
    hostWs.close(); otherWs.close();
  } finally { await t.close(); }
});

test('owner shares a terminal: members get term.shared and list it; strangers get 404', async () => {
  const { t, projectId, o, termId, share, owner, viewer, stranger } = await sharing();
  try {
    const v = await join(t.port, viewer, projectId);
    const x = connect(t.port, stranger.token); await x.opened;
    const shared = v.next((m) => m.t === 'term.shared' && m.termId === termId);
    assert.equal((await share('view')).mode, 'view');
    assert.deepEqual(await shared, { t: 'term.shared', projectId, termId, mode: 'view', owner: { id: owner.user.id, name: 'Owner' } });
    assert.deepEqual((await v.request({ t: 'term.list', projectId })).terminals, [
      { termId, owner: { id: owner.user.id, name: 'Owner' }, mode: 'view', title: 'Kiln shell' },
    ]);
    assert.equal((await o.request({ t: 'term.share', termId, mode: 'everyone' })).status, 400);
    assert.equal((await v.request({ t: 'term.share', termId, mode: 'type' })).status, 404); // not attached, so no share rights
    assert.equal((await x.request({ t: 'term.list', projectId })).status, 404);
    assert.equal((await x.request({ t: 'term.attach', termId })).status, 404);
    v.close(); x.close();
  } finally { o.close(); await t.close(); }
});

test('attach replays the scrollback, then streams live output; people lists owner and watcher', async () => {
  const { t, projectId, o, termId, share, owner, viewer } = await sharing();
  try {
    await share('view');
    await type(o, termId, 'ls\r', screen(o, termId), 'README.md  main.py  src/', 5000);
    const v = await join(t.port, viewer, projectId);
    const ownerSees = o.next((m) => m.t === 'term.people' && m.people.length === 2);
    const attached = await v.request({ t: 'term.attach', termId });
    assert.equal(attached.t, 'term.attach.ok');
    assert.equal(attached.mode, 'view');
    assert.deepEqual(attached.owner, { id: owner.user.id, name: 'Owner' });
    assert.ok(attached.scrollback.includes('README.md  main.py  src/'));
    assert.deepEqual(attached.people, [
      { id: owner.user.id, name: 'Owner', owner: true },
      { id: viewer.user.id, name: 'Vic', owner: false },
    ]);
    assert.equal((await ownerSees).mode, 'view');
    await type(o, termId, 'cat README.md\r', screen(o, termId), '# demo', 5000);
    await until(() => screen(v, termId)().includes('# demo'));
    v.close();
  } finally { o.close(); await t.close(); }
});

test('watcher input: refused in view mode and for Viewers; Editors type only in type mode and only while Editor', async () => {
  const { t, projectId, o, termId, share, editor, viewer } = await sharing();
  try {
    const e = await join(t.port, editor, projectId);
    const v = await join(t.port, viewer, projectId);
    await share('view');
    assert.equal((await e.request({ t: 'term.attach', termId })).t, 'term.attach.ok');
    assert.equal((await v.request({ t: 'term.attach', termId })).t, 'term.attach.ok');
    assert.equal((await e.request({ t: 'term.input', termId, data: 'zq' })).status, 403); // view mode: nobody types
    assert.ok(!screen(o, termId)().includes('zq'));

    await share('type');
    assert.equal((await v.request({ t: 'term.input', termId, data: 'zq' })).status, 403); // Viewer, even in type mode
    assert.ok(!screen(o, termId)().includes('zq'));
    await type(e, termId, 'ls\r', screen(e, termId), 'README.md  main.py  src/', 5000);
    await until(() => screen(o, termId)().includes('README.md  main.py  src/'));

    // The role is read from the db on every input: a demotion that bypassed the hook is still refused.
    t.ctx.db.prepare('UPDATE members SET role = ? WHERE project_id = ? AND user_id = ?').run('Viewer', projectId, editor.user.id);
    assert.equal((await e.request({ t: 'term.input', termId, data: 'zq' })).status, 403);
    e.close(); v.close();
  } finally { o.close(); await t.close(); }
});

test('owner set to off detaches watchers and hides the terminal; exit reaches watchers and announces off', async () => {
  const { t, projectId, o, termId, share, editor, viewer } = await sharing();
  try {
    const e = await join(t.port, editor, projectId);
    const v = await join(t.port, viewer, projectId);
    await share('type');
    await e.request({ t: 'term.attach', termId });
    await v.request({ t: 'term.attach', termId });

    const detached = e.next((m) => m.t === 'term.detached' && m.termId === termId);
    await share('off');
    assert.deepEqual(await detached, { t: 'term.detached', termId, reason: 'off' });
    assert.equal((await e.request({ t: 'term.input', termId, data: 'ls\r' })).status, 404);
    assert.deepEqual((await v.request({ t: 'term.list', projectId })).terminals, []);

    await share('view');
    assert.equal((await v.request({ t: 'term.attach', termId })).t, 'term.attach.ok');
    const ended = v.next((m) => m.t === 'term.exit' && m.termId === termId);
    const off = v.next((m) => m.t === 'term.shared' && m.termId === termId && m.mode === 'off');
    o.send({ t: 'term.input', termId, data: 'exit\r' });
    assert.equal((await ended).code, 0);
    assert.equal((await off).mode, 'off');
    assert.equal((await v.request({ t: 'term.attach', termId })).status, 404);
    e.close(); v.close();
  } finally { o.close(); await t.close(); }
});

test('a watcher can detach, and a closed socket detaches; the owner sees the people list shrink', async () => {
  const { t, projectId, o, termId, share, viewer } = await sharing();
  try {
    await share('view');
    const v = await join(t.port, viewer, projectId);
    await v.request({ t: 'term.attach', termId });
    const shrunk = o.next((m) => m.t === 'term.people' && m.people.length === 1);
    assert.equal((await v.request({ t: 'term.detach', termId })).t, 'term.detach.ok');
    assert.equal((await shrunk).people[0].owner, true);
    assert.equal((await v.request({ t: 'term.input', termId, data: 'x' })).status, 404);

    await v.request({ t: 'term.attach', termId });
    const again = o.next((m) => m.t === 'term.people' && m.people.length === 1);
    v.close();
    assert.equal((await again).people.length, 1);
  } finally { o.close(); await t.close(); }
});

test('demoting or removing a watcher detaches them; their input is then refused as not attached', async () => {
  const { t, projectId, owner, o, termId, share, editor, viewer } = await sharing();
  try {
    await share('type');
    const e = await join(t.port, editor, projectId);
    const v = await join(t.port, viewer, projectId);
    await e.request({ t: 'term.attach', termId });
    await v.request({ t: 'term.attach', termId });

    const eGone = e.next((m) => m.t === 'term.detached' && m.termId === termId);
    assert.equal((await patchRole(t, projectId, owner, editor, 'Viewer')).status, 200);
    assert.deepEqual(await eGone, { t: 'term.detached', termId, reason: 'access' });
    assert.equal((await e.request({ t: 'term.input', termId, data: 'ls\r' })).status, 404);

    const vGone = v.next((m) => m.t === 'term.detached' && m.termId === termId);
    assert.equal((await removeMember(t, projectId, owner, viewer)).status, 200);
    assert.equal((await vGone).reason, 'access');
    assert.equal((await v.request({ t: 'term.input', termId, data: 'ls\r' })).status, 404);
    e.close(); v.close();
  } finally { o.close(); await t.close(); }
});

test('only the owner resizes, shares or closes; attach refuses the owner, a private terminal and strangers', async () => {
  const { t, projectId, o, termId, share, viewer } = await sharing();
  try {
    await share('view');
    const v = await join(t.port, viewer, projectId);
    await v.request({ t: 'term.attach', termId });
    assert.equal((await v.request({ t: 'term.resize', termId, cols: 80, rows: 24 })).status, 403);
    assert.equal((await v.request({ t: 'term.share', termId, mode: 'type' })).status, 403);
    assert.equal((await v.request({ t: 'term.close', termId })).status, 403);
    assert.equal((await o.request({ t: 'term.attach', termId })).status, 400);
    assert.equal((await v.request({ t: 'term.attach', termId: 'nope' })).status, 404);
    await share('off');
    assert.equal((await v.request({ t: 'term.attach', termId })).status, 404);
    v.close();
  } finally { o.close(); await t.close(); }
});

test('the scrollback a watcher gets is capped at the last 64 KB', async () => {
  const { t, projectId, o, termId, share, viewer } = await sharing({ ...FILES, 'big.txt': 'a'.repeat(200 * 1024) + '\nEND\n' });
  try {
    await share('view');
    await type(o, termId, 'cat big.txt\r', screen(o, termId), 'END\r\nkiln:/project$ ', 15000);
    const v = await join(t.port, viewer, projectId);
    const { scrollback } = await v.request({ t: 'term.attach', termId });
    assert.equal(scrollback.length, 64 * 1024);
    assert.ok(scrollback.endsWith('END\r\nkiln:/project$ '));
    v.close();
  } finally { o.close(); await t.close(); }
});
