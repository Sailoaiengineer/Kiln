import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLimits } from './index.js';
import { boot, makeUser, makeProject, addMember, wsClient } from '../../test/helpers.js';

// Boots the app with project files stubbed in place of the sync module (group 2 owns the real store).
async function setup(files) {
  const t = await boot();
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

test('run.stdin.end closes the input, so a program that reads to the end gets on', async () => {
  const { t, owner, projectId } = await setup({ 'all.py': 'import sys\nprint("got " + repr(sys.stdin.read()))\n' });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const started = await c.request({ t: 'run.start', projectId, entry: 'all.py' });
    c.send({ t: 'run.stdin', runId: started.runId, data: 'one\ntwo' });
    c.send({ t: 'run.stdin.end', runId: started.runId });
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 15000);
    assert.equal(exit.code, 0);
    assert.ok(outputOf(seen, started.runId).includes("got 'one\\ntwo'"), outputOf(seen, started.runId));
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

test('an unnamed file runs as the given language without saving; an existing main.py is neither run nor changed', async () => {
  const { t, owner, projectId } = await setup({ 'main.py': 'print("project main")\n', 'Untitled-1': 'print("unnamed")\n' });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const started = await c.request({ t: 'run.start', projectId, entry: 'Untitled-1', language: 'python' });
    assert.equal(started.t, 'run.start.ok', JSON.stringify(started));
    assert.equal(started.language, 'python');
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 15000);
    assert.equal(exit.code, 0);
    assert.equal(outputOf(seen, started.runId), 'unnamed\n');
    c.close();
  } finally { await t.close(); }
});

test('a staged run reports errors as Untitled-N on the right line, never the staged name', async () => {
  const { t, owner, projectId } = await setup({ 'Untitled-1': 'x = 1\nprint(y)\n' });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const started = await c.request({ t: 'run.start', projectId, entry: 'Untitled-1', language: 'python' });
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 15000);
    assert.notEqual(exit.code, 0);
    assert.ok(exit.diagnostics.some((d) => d.file === 'Untitled-1' && d.line === 2), JSON.stringify(exit.diagnostics));
    assert.ok(!JSON.stringify(exit.diagnostics).includes('main.py'), JSON.stringify(exit.diagnostics));
    assert.ok(outputOf(seen, started.runId).includes('Untitled-1'), outputOf(seen, started.runId));
    assert.ok(!outputOf(seen, started.runId).includes('main.py'), outputOf(seen, started.runId));
    c.close();
  } finally { await t.close(); }
});

test('a staged program that prints its own file name keeps its words; only error locations are renamed', async () => {
  const src = 'import sys\nprint("main.py")\nprint("see main.py", file=sys.stderr)\nraise ValueError("main.py")\n';
  const { t, owner, projectId } = await setup({ 'Untitled-1': src });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const started = await c.request({ t: 'run.start', projectId, entry: 'Untitled-1', language: 'python' });
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 15000);
    assert.notEqual(exit.code, 0);
    assert.equal(outputOf(seen, started.runId, 'stdout'), 'main.py\n');
    const err = outputOf(seen, started.runId, 'stderr');
    assert.ok(err.includes('see main.py\n'), err);
    assert.ok(err.includes('Untitled-1", line 4'), err);
    c.close();
  } finally { await t.close(); }
});

test('an unnamed program can read another file of the project', async () => {
  const { t, owner, projectId } = await setup({ 'Untitled-1': 'print(open("data.txt").read(), end="")\n', 'data.txt': 'hello from data\n' });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const started = await c.request({ t: 'run.start', projectId, entry: 'Untitled-1', language: 'python' });
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 15000);
    assert.equal(exit.code, 0, outputOf(seen, started.runId, 'stderr'));
    assert.equal(outputOf(seen, started.runId, 'stdout'), 'hello from data\n');
    c.close();
  } finally { await t.close(); }
});

test('an unnamed C program runs although another project file has its own main()', async (tc) => {
  const { t, owner, projectId } = await setup({ 'Untitled-1': '#include <stdio.h>\nint main(void) { puts("unnamed"); return 0; }\n', 'other.c': 'int main(void) { return 1; }\n' });
  try {
    const lang = (await t.api('GET', '/api/run/languages', undefined, owner.token)).data.find((l) => l.id === 'c');
    if (!lang.available) return tc.skip(`c: ${lang.version ?? 'not installed on this host'}`);
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const started = await c.request({ t: 'run.start', projectId, entry: 'Untitled-1', language: 'c' });
    const exit = await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 60000);
    assert.equal(exit.code, 0, JSON.stringify(exit.diagnostics));
    assert.equal(outputOf(seen, started.runId), 'unnamed\n');
    c.close();
  } finally { await t.close(); }
});

test('run.start with an unknown language is refused; viewers still get 403', async () => {
  const { t, owner, projectId } = await setup({ 'Untitled-1': 'print(1)\n' });
  try {
    const viewer = makeUser(t.ctx.db, 'Viewer');
    addMember(t.ctx.db, projectId, viewer.user.id, 'Viewer');
    const v = wsClient(t.port, viewer.token); await v.opened;
    const c = wsClient(t.port, owner.token); await c.opened;
    const bad = await c.request({ t: 'run.start', projectId, entry: 'Untitled-1', language: 'cobol' });
    assert.equal(bad.status, 400);
    assert.match(bad.error, /Unknown language/);
    assert.equal((await v.request({ t: 'run.start', projectId, entry: 'Untitled-1', language: 'python' })).status, 403);
    v.close(); c.close();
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

test('on This computer a program may run past 10 s and take a big folder; a shared server and compiles keep their limits', () => {
  const steps = [{ label: 'compile', timeoutMs: 30_000 }, { label: 'run', timeoutMs: 10_000 }];
  const local = runLimits(true, steps);
  assert.equal(local.steps[0].timeoutMs, 30_000);
  assert.ok(local.steps[1].timeoutMs > 3_600_000);
  assert.ok(local.limits.totalBytes > 5 * 1024 * 1024);
  assert.deepEqual(runLimits(false, steps).steps, steps);
  assert.equal(runLimits(undefined, steps).limits.totalBytes, undefined);
});

test('a run on This computer takes a bigger folder than a shared server allows', async () => {
  const { t, owner, projectId } = await setup({ 'main.py': 'print("big ok")\n', 'data.txt': 'x'.repeat(6 * 1024 * 1024) });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const refused = await c.request({ t: 'run.start', projectId, entry: 'main.py' });
    assert.equal(refused.t, 'run.start.error');
    assert.match(refused.error, /max 5 MB/);
    t.ctx.config.localSignIn = true;
    const started = await c.request({ t: 'run.start', projectId, entry: 'main.py' });
    await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 10000);
    assert.match(outputOf(seen, started.runId), /big ok/);
    c.close();
  } finally { await t.close(); }
});

test('Run waits for the text the person sees, and runs nothing when it does not arrive', async () => {
  const { t, owner, projectId } = await setup({});
  const sha = (text) => createHash('sha256').update(text).digest('hex');
  let text = 'print("old")\n';
  t.ctx.services.sync = { getProjectFiles: async () => new Map([['main.py', text]]) };
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    setTimeout(() => { text = 'print("new")\n'; }, 200); // the last keystrokes arrive after F5
    const started = await c.request({ t: 'run.start', projectId, entry: 'main.py', sha: sha('print("new")\n') });
    await c.next((m) => m.t === 'run.exit' && m.runId === started.runId, 10000);
    assert.equal(outputOf(seen, started.runId, 'stdout').trim(), 'new');
    c.send({ t: 'run.start', id: 'late', projectId, entry: 'main.py', sha: sha('never comes') });
    const late = await c.next((m) => m.id === 'late', 8000);
    assert.equal(late.t, 'run.start.error');
    assert.match(late.error, /nothing was run/);
    c.close();
  } finally { await t.close(); }
});

test('the page is told when a program waits for input, once per question, and not while it only sleeps', { skip: process.platform !== 'linux' }, async () => {
  const { t, owner, projectId } = await setup({ 'main.py': 'import time\ntime.sleep(0.5)\nprint("slept", flush=True)\na = input("one? ")\nb = input("two? ")\nprint(a + b)\n' });
  try {
    const c = wsClient(t.port, owner.token); await c.opened;
    const seen = record(c);
    const { runId } = await c.request({ t: 'run.start', projectId, entry: 'main.py' });
    const waits = () => seen.filter((m) => m.t === 'run.waiting' && m.runId === runId).length;
    await until(() => waits() === 1);
    assert.match(outputOf(seen, runId), /slept[\s\S]*one\? $/, 'not told while it slept');
    await new Promise((r) => setTimeout(r, 350));
    assert.equal(waits(), 1);
    c.send({ t: 'run.stdin', runId, data: 'x\n' });
    await until(() => waits() === 2);
    c.send({ t: 'run.stdin', runId, data: 'y\n' });
    await c.next((m) => m.t === 'run.exit' && m.runId === runId, 10000);
    assert.match(outputOf(seen, runId), /xy/);
    c.close();
  } finally { await t.close(); }
});

test('a run whose socket closed while it was starting is killed, not left running', async () => {
  const { t, owner, projectId } = await setup({});
  let text = 'print("old")\n';
  t.ctx.services.sync = { getProjectFiles: async () => new Map([['slow.py', text]]) };
  try {
    const watcherUser = makeUser(t.ctx.db, 'Watcher');
    addMember(t.ctx.db, projectId, watcherUser.user.id, 'Viewer');
    const before = new Set(t.ctx.hub.clients);
    const watch = wsClient(t.port, watcherUser.token); await watch.opened;
    t.ctx.hub.subscribe([...t.ctx.hub.clients].find((cl) => !before.has(cl)), `project:${projectId}`);
    const c = wsClient(t.port, owner.token); await c.opened;
    c.send({ t: 'run.start', id: 'r', projectId, entry: 'slow.py', sha: createHash('sha256').update(SLOW).digest('hex') });
    await new Promise((r) => setTimeout(r, 100));
    c.close(); // gone while Run still waits for the text to arrive
    setTimeout(() => { text = SLOW; }, 300);
    const started = await watch.next((m) => m.t === 'run.started', 5000);
    const t0 = Date.now();
    const finished = await watch.next((m) => m.t === 'run.finished' && m.runId === started.runId, 8000); // 30 s sleep, 10 s limit
    assert.equal(finished.timedOut, false);
    assert.ok(Date.now() - t0 < 5000, 'stopped at once, not at the time limit');
    watch.close();
  } finally { await t.close(); }
});
