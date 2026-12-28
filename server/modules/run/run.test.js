import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember, wsClient } from '../../test/helpers.js';

// Boots the app with project files stubbed in place of the sync module (group 2 owns the real store).
async function setup(files, overrides = {}) {
  const t = await boot(overrides);
  const owner = makeUser(t.ctx.db, 'Owner');
  const projectId = makeProject(t.ctx.db, owner.user.id);
  t.ctx.services.sync = { getProjectFiles: async () => new Map(Object.entries(files)) };
  return { t, owner, projectId };
}

// Every message the client receives, in order (wsClient.next also keeps them, this is for output text).
function record(c) {
  const seen = [];
  c.ws.on('message', (d) => seen.push(JSON.parse(d.toString())));
  return seen;
}

// Prints before sleeping, so a test can tell the program is running before it kills it.
const SLOW = 'import time\nprint("ready", flush=True)\ntime.sleep(30)\n';

async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const outputOf = (seen, runId, stream) => seen.filter((m) => m.t === 'run.output' && m.runId === runId && (!stream || m.stream === stream)).map((m) => m.data).join('');

test('python hello world runs end to end over ws', async () => {
  const { t, owner, projectId } = await setup({ 'main.py': 'print("hello kiln")\n' });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const started = await c.request({ t: 'run.start', projectId, entry: 'main.py' });
    assert.equal(started.t, 'run.start.ok');
    assert.equal(started.language, 'python');
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 15000);
    assert.equal(exit.code, 0);
    assert.equal(exit.timedOut, false);
    assert.equal(outputOf(seen, started.runId), 'hello kiln\n');
    assert.deepEqual(exit.diagnostics, []);
    c.close();
  } finally { await t.close(); }
});

test('a C compile error comes back as a diagnostic on its line', async () => {
  const { t, owner, projectId } = await setup({
    'main.c': '#include <stdio.h>\nint main(void) {\n  int x = missing + 1;\n  printf("%d\\n", x);\n  return 0;\n}\n',
  });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const started = await c.request({ t: 'run.start', projectId, entry: 'main.c' });
    assert.equal(started.language, 'c');
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 60000);
    assert.notEqual(exit.code, 0);
    assert.ok(exit.diagnostics.some((d) => d.file === 'main.c' && d.line === 3 && d.column === 11 && d.severity === 'error'), JSON.stringify(exit.diagnostics));
    c.close();
  } finally { await t.close(); }
});

test('a Node runtime error prints the absolute workdir path; the diagnostic still names the project file and line', async () => {
  const { t, owner, projectId } = await setup({ 'main.js': 'function f() {\n  throw new Error("boom");\n}\nf();\n' });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const started = await c.request({ t: 'run.start', projectId, entry: 'main.js' });
    assert.equal(started.language, 'javascript');
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 15000);
    assert.deepEqual(exit.diagnostics.find((d) => d.file === 'main.js'), { file: 'main.js', line: 2, column: 3, severity: 'error', message: 'Error: boom' }, JSON.stringify(exit.diagnostics));
    c.close();
  } finally { await t.close(); }
});

test('stdin reaches the program and its answer streams back', async () => {
  const { t, owner, projectId } = await setup({ 'ask.py': 'name = input("name? ")\nprint("hi " + name)\n' });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const started = await c.request({ t: 'run.start', projectId, entry: 'ask.py' });
    await until(() => outputOf(seen, started.runId).includes('name?'));
    c.send({ t: 'run.stdin', runId: started.runId, data: 'kiln\n' });
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId);
    assert.equal(exit.code, 0);
    assert.ok(outputOf(seen, started.runId).includes('hi kiln'));
    c.close();
  } finally { await t.close(); }
});

test('kill stops a running program; only its owner may kill or feed it', async () => {
  const { t, owner, projectId } = await setup({ 'slow.py': SLOW });
  try {
    const editor = makeUser(t.ctx.db, 'Editor');
    addMember(t.ctx.db, projectId, editor.user.id, 'Editor');
    const c = wsClient(t.port, owner.token); await c.opened;
    const other = wsClient(t.port, editor.token); await other.opened;
    const seen = record(c);
    const started = await c.request({ t: 'run.start', projectId, entry: 'slow.py' });
    await until(() => outputOf(seen, started.runId).includes('ready'));
    assert.equal((await other.request({ t: 'run.kill', runId: started.runId })).status, 404);
    assert.equal((await c.request({ t: 'run.kill', runId: started.runId })).t, 'run.kill.ok');
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 5000);
    assert.equal(exit.killed, true);
    assert.equal(exit.signal, 'SIGKILL');
    c.close(); other.close();
  } finally { await t.close(); }
});

test('Viewers get 403, non-members 404, and bad input 400', async () => {
  const { t, owner, projectId } = await setup({ 'main.py': 'print(1)\n', 'notes.txt': 'x' });
  try {
    const viewer = makeUser(t.ctx.db, 'Viewer');
    addMember(t.ctx.db, projectId, viewer.user.id, 'Viewer');
    const outsider = makeUser(t.ctx.db, 'Outsider');
    const v = wsClient(t.port, viewer.token); await v.opened;
    const o = wsClient(t.port, outsider.token); await o.opened;
    const c = wsClient(t.port, owner.token); await c.opened;
    assert.equal((await v.request({ t: 'run.start', projectId, entry: 'main.py' })).status, 403);
    assert.equal((await o.request({ t: 'run.start', projectId, entry: 'main.py' })).status, 404);
    assert.equal((await c.request({ t: 'run.start', projectId, entry: 'missing.py' })).status, 400);
    assert.equal((await c.request({ t: 'run.start', projectId, entry: 'notes.txt' })).status, 400);
    assert.equal((await c.request({ t: 'run.start', projectId, entry: 'main.py', args: Array(21).fill('a') })).status, 400);
    assert.equal((await c.request({ t: 'run.start', projectId, entry: 'main.py', args: ['x'.repeat(201)] })).status, 400);
    v.close(); o.close(); c.close();
  } finally { await t.close(); }
});

test('at most 2 runs per user and 6 per project, then 429', async () => {
  const { t, owner, projectId } = await setup({ 'slow.py': SLOW });
  const clients = [];
  try {
    const members = [owner];
    for (let i = 0; i < 3; i++) {
      const u = makeUser(t.ctx.db, `Editor ${i}`);
      addMember(t.ctx.db, projectId, u.user.id, 'Editor');
      members.push(u);
    }
    const runIds = [];
    for (let i = 0; i < 3; i++) {
      const c = wsClient(t.port, members[i].token); await c.opened; clients.push(c);
      for (let j = 0; j < 2; j++) {
        const r = await c.request({ t: 'run.start', projectId, entry: 'slow.py' });
        assert.equal(r.t, 'run.start.ok');
        runIds.push([c, r.runId]);
      }
    }
    const extra = wsClient(t.port, members[3].token); await extra.opened; clients.push(extra);
    const denied = await extra.request({ t: 'run.start', projectId, entry: 'slow.py' });
    assert.equal(denied.status, 429);
    assert.match(denied.error, /6 runs/);
    const second = await clients[0].request({ t: 'run.start', projectId, entry: 'slow.py' });
    assert.equal(second.status, 429);
    assert.match(second.error, /2 runs/);
    for (const [c, runId] of runIds) await c.request({ t: 'run.kill', runId });
  } finally {
    for (const c of clients) c.close();
    await t.close();
  }
});

test('the server-wide cap on running programs answers 503 until one ends', async () => {
  const { t, owner, projectId } = await setup({ 'slow.py': SLOW }, { maxRuns: 1 });
  const other = makeUser(t.ctx.db, 'Other');
  const otherProject = makeProject(t.ctx.db, other.user.id);
  const a = wsClient(t.port, owner.token); const b = wsClient(t.port, other.token);
  try {
    await a.opened; await b.opened;
    const first = await a.request({ t: 'run.start', projectId, entry: 'slow.py' });
    assert.equal(first.t, 'run.start.ok');
    const busy = await b.request({ t: 'run.start', projectId: otherProject, entry: 'slow.py' });
    assert.equal(busy.status, 503);
    assert.match(busy.error, /Try again in a minute/);
    await a.request({ t: 'run.kill', runId: first.runId });
    await a.next((m) => m.t === 'run.exit' && m.runId === first.runId, 15000);
    const after = await b.request({ t: 'run.start', projectId: otherProject, entry: 'slow.py' });
    assert.equal(after.t, 'run.start.ok');
    await b.request({ t: 'run.kill', runId: after.runId });
  } finally { a.close(); b.close(); await t.close(); }
});

test('closing the socket kills its run and announces run.started and run.finished to the project', async () => {
  const { t, owner, projectId } = await setup({ 'slow.py': SLOW });
  try {
    const watcherUser = makeUser(t.ctx.db, 'Watcher');
    addMember(t.ctx.db, projectId, watcherUser.user.id, 'Viewer');
    const before = new Set(t.ctx.hub.clients);
    const watch = wsClient(t.port, watcherUser.token); await watch.opened;
    // Clients join project:<id> through the projects module; this test joins the topic directly.
    const watcherSocket = [...t.ctx.hub.clients].find((cl) => !before.has(cl));
    t.ctx.hub.subscribe(watcherSocket, `project:${projectId}`);

    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const started = await c.request({ t: 'run.start', projectId, entry: 'slow.py' });
    const announced = await watch.next((m) => m.t === 'run.started' && m.runId === started.runId);
    assert.equal(announced.userId, owner.user.id);
    assert.equal(announced.entry, 'slow.py');

    await until(() => outputOf(seen, started.runId).includes('ready'));
    c.close();
    const finished = await watch.next((m) => m.t === 'run.finished' && m.runId === started.runId, 5000);
    assert.equal(finished.signal, 'SIGKILL');
    assert.equal(finished.timedOut, false);
    watch.close();
  } finally { await t.close(); }
});

test('GET /api/run/languages lists every language with availability', async () => {
  const { t, owner } = await setup({});
  try {
    const r = await t.api('GET', '/api/run/languages', undefined, owner.token);
    assert.equal(r.status, 200);
    const py = r.data.find((l) => l.id === 'python');
    assert.equal(py.name, 'Python');
    assert.equal(typeof py.available, 'boolean');
    assert.ok(r.data.some((l) => l.id === 'c'));
    assert.equal((await t.api('GET', '/api/run/languages')).status, 401);
  } finally { await t.close(); }
});

test('a Reel page runs in process: exit 0 with no toolchain, its warnings on Output and Problems', async () => {
  const { t, owner, projectId } = await setup({ 'index.reel': '<reel title="Home" look="none">\n  <section lenght="200%" pin>\n    <p>Hello</p>\n  </section>\n</reel>\n' });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const started = await c.request({ t: 'run.start', projectId, entry: 'index.reel' });
    assert.equal(started.t, 'run.start.ok');
    assert.equal(started.language, 'reel');
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 15000);
    assert.equal(exit.code, 0);
    assert.equal(typeof exit.durationMs, 'number');
    assert.ok(exit.diagnostics.length > 0 && exit.diagnostics.every((d) => d.severity === 'warning' && d.file === 'index.reel'));
    assert.equal(outputOf(seen, started.runId, 'stderr'), '');
    assert.match(outputOf(seen, started.runId, 'stdout'), /^index\.reel:2: warning: .*did you mean "length"/);
    c.close();
  } finally { await t.close(); }
});

test('a Reel compile error exits 1 with a diagnostic on its line and an error line on Output', async () => {
  const { t, owner, projectId } = await setup({ 'index.reel': '<reel title="Bad" bg="auto">\n  <section>\n    <p>Hi</p>\n  </section>\n</reel>\n' });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const started = await c.request({ t: 'run.start', projectId, entry: 'index.reel' });
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 15000);
    assert.equal(exit.code, 1);
    assert.equal(exit.diagnostics.length, 1);
    assert.deepEqual(
      { file: exit.diagnostics[0].file, line: exit.diagnostics[0].line, severity: exit.diagnostics[0].severity },
      { file: 'index.reel', line: 1, severity: 'error' },
    );
    assert.match(outputOf(seen, started.runId, 'stderr'), /^index\.reel:1: error: /);
    c.close();
  } finally { await t.close(); }
});

test('GET /api/run/languages lists Reel as available without a toolchain', async () => {
  const { t, owner } = await setup({});
  try {
    const r = await t.api('GET', '/api/run/languages', undefined, owner.token);
    assert.deepEqual(r.data.find((l) => l.id === 'reel'), { id: 'reel', name: 'Reel', extensions: ['.reel'], available: true, version: 'built in' });
  } finally { await t.close(); }
});

// Every language's hello world through run.start on the real sandbox. Languages the host lacks are skipped by name.
const HELLO = {
  python: ['main.py', 'print("hello kiln")\n'],
  javascript: ['main.js', 'console.log("hello kiln")\n'],
  typescript: ['main.ts', 'const greeting: string = "hello kiln";\nconsole.log(greeting);\n'],
  rust: ['main.rs', 'fn main() { println!("hello kiln"); }\n'],
  c: ['main.c', '#include <stdio.h>\nint main(void) { puts("hello kiln"); return 0; }\n'],
  cpp: ['main.cpp', '#include <iostream>\nint main() { std::cout << "hello kiln" << std::endl; }\n'],
  go: ['main.go', 'package main\n\nimport "fmt"\n\nfunc main() { fmt.Println("hello kiln") }\n'],
  java: ['Main.java', 'public class Main { public static void main(String[] a) { System.out.println("hello kiln"); } }\n'],
  ruby: ['main.rb', 'puts "hello kiln"\n'],
  php: ['main.php', '<?php echo "hello kiln\\n";\n'],
  bash: ['main.sh', 'echo "hello kiln"\n'],
};

for (const [id, [entry, source]] of Object.entries(HELLO)) {
  test(`hello world runs in ${id} through run.start`, { timeout: 240000 }, async (tc) => {
    const { t, owner, projectId } = await setup({ [entry]: source });
    try {
      const lang = (await t.api('GET', '/api/run/languages', undefined, owner.token)).data.find((l) => l.id === id);
      if (!lang.available) return tc.skip(`${id}: ${lang.version ?? 'not installed on this host'}`);
      const c = wsClient(t.port, owner.token); await c.opened;
      const seen = record(c);
      const started = await c.request({ t: 'run.start', projectId, entry });
      assert.equal(started.t, 'run.start.ok', JSON.stringify(started));
      assert.equal(started.language, id);
      const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 220000);
      assert.equal(exit.code, 0, outputOf(seen, started.runId));
      assert.equal(outputOf(seen, started.runId, 'stdout').trim(), 'hello kiln');
      c.close();
    } finally { await t.close(); }
  });
}
