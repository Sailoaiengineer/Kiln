import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chmod, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSandbox, dockerArgs } from './sandbox.js';

const NODE = process.execPath;

// Each test gets its own data dir. It is 0755 so an unprivileged step (uid 65534 when running as root) can reach its cwd.
async function setup(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'kiln-sbx-'));
  await chmod(dataDir, 0o755);
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  return { dataDir, sb: createSandbox({ sandbox: 'process', dataDir }) };
}

async function runsLeft(dataDir) {
  return readdir(path.join(dataDir, 'runs')).catch(() => []);
}

function stdoutOf(out) {
  return out.filter(([s]) => s === 'stdout').map(([, t]) => t).join('');
}

function alive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  // A zombie has exited; it only waits to be reaped.
  return process.platform !== 'linux' || !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
}

test('hello world: input files are in the cwd, stdout and stderr are both reported', async (t) => {
  const { dataDir, sb } = await setup(t);
  const out = [];
  const h = sb.run({
    files: { 'src/name.txt': 'kiln' },
    steps: [{ cmd: [NODE, '-e', "console.log('hello', require('fs').readFileSync('src/name.txt', 'utf8')); console.error('warn')"], timeoutMs: 5000, memMb: null, label: 'hello' }],
    onOutput: (stream, text) => out.push([stream, text]),
  });
  const r = await h.done;
  assert.equal(stdoutOf(out), 'hello kiln\n');
  assert.ok(out.some(([s, t]) => s === 'stderr' && t === 'warn\n'));
  assert.equal(r.code, 0);
  assert.equal(r.signal, null);
  assert.equal(r.failedStep, null);
  assert.equal(r.timedOut, false);
  assert.equal(r.killed, false);
  assert.equal(r.outputTruncated, false);
  assert.deepEqual(await runsLeft(dataDir), []);
});

test('steps run as an unprivileged user when root, and get only the minimal env', { skip: process.platform === 'win32' && 'Windows has no uids, and steps get the whole env there (SystemRoot and friends)' }, async (t) => {
  const { sb } = await setup(t);
  process.env.KILN_TEST_SECRET = 'leak';
  t.after(() => { delete process.env.KILN_TEST_SECRET; });
  const out = [];
  const script = "console.log(JSON.stringify({ uid: process.getuid(), foo: process.env.FOO, secret: process.env.KILN_TEST_SECRET ?? null, home: process.env.HOME === process.cwd(), tmp: process.env.TMPDIR === process.cwd() + '/.tmp' }))";
  await sb.run({ files: {}, steps: [{ cmd: [NODE, '-e', script], timeoutMs: 5000, memMb: null }], env: { FOO: 'bar' }, onOutput: (s, x) => out.push([s, x]) }).done;
  const got = JSON.parse(stdoutOf(out));
  assert.equal(got.foo, 'bar');
  assert.equal(got.secret, null);
  assert.equal(got.home, true);
  assert.equal(got.tmp, true);
  if (process.getuid() === 0) assert.equal(got.uid, 65534);
});

test('stdin round trip reaches the running step, including input written before it started', async (t) => {
  const { sb } = await setup(t);
  let seen = '';
  let onEcho;
  const echoed = new Promise((resolve) => { onEcho = resolve; });
  const script = "process.stdin.on('data', (d) => process.stdout.write('echo:' + d)); process.stdin.on('end', () => process.exit(0))";
  const h = sb.run({
    files: {},
    steps: [{ cmd: [NODE, '-e', script], timeoutMs: 5000, memMb: null }],
    onOutput: (stream, text) => {
      if (stream !== 'stdout') return;
      seen += text;
      if (seen.includes('echo:a\n')) onEcho();
    },
  });
  h.write('a\n');
  await Promise.race([echoed, h.done]);
  h.write('b\n');
  h.closeStdin();
  const r = await h.done;
  assert.equal(seen, 'echo:a\necho:b\n');
  assert.equal(r.code, 0);
});

test('multi-step run stops at the first failure and reports failedStep', async (t) => {
  const { sb } = await setup(t);
  const out = [];
  const r = await sb.run({
    files: {},
    steps: [
      { cmd: [NODE, '-e', "console.log('one')"], timeoutMs: 5000, memMb: null },
      { cmd: [NODE, '-e', "console.log('two'); process.exit(3)"], timeoutMs: 5000, memMb: null },
      { cmd: [NODE, '-e', "console.log('three')"], timeoutMs: 5000, memMb: null },
    ],
    onOutput: (s, x) => out.push([s, x]),
  }).done;
  assert.equal(stdoutOf(out), 'one\ntwo\n');
  assert.equal(r.failedStep, 1);
  assert.equal(r.code, 3);
  assert.equal(r.killed, false);
});

test('a step that cannot be started fails the run with a system notice', async (t) => {
  const { sb } = await setup(t);
  const out = [];
  const r = await sb.run({
    files: {},
    steps: [{ cmd: ['kiln-no-such-binary-xyz'], timeoutMs: 5000, memMb: null }],
    onOutput: (s, x) => out.push([s, x]),
  }).done;
  // With prlimit in front, the wrapper exits 126 and explains on stderr; without it, spawn reports an error instead.
  assert.equal(r.failedStep, 0);
  assert.notEqual(r.code, 0);
  assert.ok(out.length > 0, 'the failure must be visible to the user');
});

test('timeout kills the step and every child process it started', async (t) => {
  const { dataDir, sb } = await setup(t);
  const out = [];
  const script = "const { spawn } = require('child_process'); const c = spawn('sleep', ['30']); console.log('child ' + c.pid); setInterval(() => {}, 1000);";
  const started = Date.now();
  const r = await sb.run({
    files: {},
    steps: [{ cmd: [NODE, '-e', script], timeoutMs: 1000, memMb: null, label: 'spin' }],
    onOutput: (s, x) => out.push([s, x]),
  }).done;
  assert.equal(r.timedOut, true);
  assert.equal(r.failedStep, 0);
  assert.equal(r.code, null);
  assert.equal(r.signal, 'SIGKILL');
  assert.ok(Date.now() - started < 5000, 'run should end shortly after the timeout');
  assert.ok(out.some(([s, x]) => s === 'system' && x.includes('timed out')));

  const pid = Number(/child (\d+)/.exec(stdoutOf(out))[1]);
  const deadline = Date.now() + 2000;
  while (alive(pid) && Date.now() < deadline) await new Promise((res) => setTimeout(res, 50));
  assert.equal(alive(pid), false, 'grandchild survived the timeout');
  assert.deepEqual(await runsLeft(dataDir), []);
});

test('kill() stops a running step and the run resolves with killed set', async (t) => {
  const { sb } = await setup(t);
  const h = sb.run({ files: {}, steps: [{ cmd: [NODE, '-e', 'setInterval(() => {}, 1000)'], timeoutMs: 30000, memMb: null }] });
  await new Promise((res) => setTimeout(res, 300));
  h.kill();
  const r = await h.done;
  assert.equal(r.killed, true);
  assert.equal(r.failedStep, 0);
  assert.ok(r.durationMs < 10000);
});

test('output cap truncates, emits a notice and stops the run', async (t) => {
  const { dataDir, sb } = await setup(t);
  const out = [];
  const started = Date.now();
  const r = await sb.run({
    files: {},
    steps: [{ cmd: [NODE, '-e', "while (true) process.stdout.write('x'.repeat(1000))"], timeoutMs: 20000, memMb: null }],
    limits: { outputBytes: 10000 },
    onOutput: (s, x) => out.push([s, x]),
  }).done;
  assert.equal(r.outputTruncated, true);
  assert.equal(r.failedStep, 0);
  assert.equal(stdoutOf(out).length, 10000);
  assert.ok(out.some(([s, x]) => s === 'system' && x.includes('output limit')));
  assert.ok(Date.now() - started < 10000, 'the looping program must be killed, not waited for');
  assert.deepEqual(await runsLeft(dataDir), []);
});

test('a multi-byte character split across chunks is decoded whole', async (t) => {
  const { sb } = await setup(t);
  const script = [
    "const b = Buffer.from('\u20ac', 'utf8');", // 3 bytes: e2 82 ac
    'process.stdout.write(b.subarray(0, 1));',
    "setTimeout(() => process.stdout.write(Buffer.concat([b.subarray(1), Buffer.from('ok\\n')])), 200);",
  ].join(' ');
  const out = [];
  await sb.run({ files: {}, steps: [{ cmd: [NODE, '-e', script], timeoutMs: 5000, memMb: null }], onOutput: (s, x) => out.push([s, x]) }).done;
  assert.equal(stdoutOf(out), '\u20acok\n');
  assert.ok(!stdoutOf(out).includes('\ufffd'));
});

test('memMb sets an address-space limit and a null memMb leaves it unlimited', { skip: process.platform !== 'linux' && 'reads /proc/self/limits, set by prlimit (Linux only)' }, async (t) => {
  const { sb } = await setup(t);
  const procLimits = (memMb) => {
    const out = [];
    return sb.run({ files: {}, steps: [{ cmd: [NODE, '-e', "console.log(require('fs').readFileSync('/proc/self/limits', 'utf8'))"], timeoutMs: 5000, memMb }], onOutput: (s, x) => out.push([s, x]) })
      .done.then((r) => ({ r, text: stdoutOf(out) }));
  };
  const limited = await procLimits(2048);
  assert.equal(limited.r.code, 0);
  assert.match(limited.text, /Max address space\s+2147483648\s/);
  if (process.getuid() === 0) assert.match(limited.text, /Max processes\s+64\s/);
  const free = await procLimits(null);
  assert.match(free.text, /Max address space\s+unlimited\s/);
});

test('path validation throws before anything is started', async (t) => {
  const { dataDir, sb } = await setup(t);
  const steps = [{ cmd: [NODE, '-e', ''], timeoutMs: 1000, memMb: null }];
  for (const bad of ['../x', '/etc/passwd', 'a/../../b', 'a\0b', 'x'.repeat(257), 'a\\b', 'a//b', 'a/.']) {
    assert.throws(() => sb.run({ files: { [bad]: 'x' }, steps }), /file path|segment/, bad);
  }
  assert.throws(() => sb.run({ files: { a: 'x', 'a/b': 'y' }, steps }), /both a file and a directory/);
  assert.throws(() => sb.run({ files: new Map(Array.from({ length: 2001 }, (_, i) => [`f${i}`, ''])), steps }), /too many files/);
  const big = Array.from({ length: 6 }, (_, i) => [`f${i}`, 'x'.repeat(1024 * 1024)]);
  assert.throws(() => sb.run({ files: Object.fromEntries(big), steps }), /5 MB/);
  assert.throws(() => sb.run({ files: {}, steps: [] }), /non-empty array/);
  assert.throws(() => sb.run({ files: {}, steps: [{ cmd: [], timeoutMs: 1000 }] }), /cmd/);
  assert.throws(() => sb.run({ files: {}, steps: [{ cmd: ['x'], timeoutMs: 0 }] }), /timeoutMs/);
  assert.deepEqual(await runsLeft(dataDir), []);
});

test('code writes stay in the workdir, and the workdir is removed afterwards', async (t) => {
  const { dataDir, sb } = await setup(t);
  const out = [];
  const script = "require('fs').writeFileSync('out.txt', 'data'); console.log(process.cwd())";
  const r = await sb.run({ files: {}, steps: [{ cmd: [NODE, '-e', script], timeoutMs: 5000, memMb: null }], onOutput: (s, x) => out.push([s, x]) }).done;
  assert.equal(r.code, 0);
  const cwd = stdoutOf(out).trim();
  assert.ok(cwd.startsWith(path.join(dataDir, 'runs') + path.sep), `cwd ${cwd} is outside the runs dir`);
  assert.deepEqual(await readdir(dataDir), ['runs']);
  assert.deepEqual(await runsLeft(dataDir), []);
});

test('the docker driver needs a valid image and a known driver name', async (t) => {
  const { dataDir } = await setup(t);
  assert.throws(() => createSandbox({ sandbox: 'vm', dataDir }), /driver/);
  const sb = createSandbox({ sandbox: 'docker', dataDir });
  assert.equal(sb.driver, 'docker');
  const steps = [{ cmd: ['true'], timeoutMs: 1000, memMb: null }];
  assert.throws(() => sb.run({ files: {}, steps }), /image/);
  assert.throws(() => sb.run({ files: {}, steps, image: '--privileged' }), /image/);
});

test('dockerArgs builds the hardened docker run command', () => {
  const args = dockerArgs({
    name: 'kiln-run-1',
    workdir: '/data/runs/abc',
    image: 'kiln/python:3',
    cmd: ['python3', 'main.py'],
    env: { FOO: 'bar' },
    memMb: 256,
    pids: 32,
    fileMb: 10,
    cpuSec: 5,
    labels: ['kiln.instance=x', 'kiln.sandbox=run'],
  });
  assert.deepEqual(args, [
    'run', '--rm', '-i', '--name', 'kiln-run-1',
    '--label', 'kiln.instance=x', '--label', 'kiln.sandbox=run',
    '--pull', 'never',
    '--network', 'none',
    '--memory', '256m', '--memory-swap', '256m', '--cpus', '1', '--pids-limit', '32',
    '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
    '--user', '65534:65534', '--security-opt', 'no-new-privileges', '--cap-drop', 'ALL',
    '--ulimit', `fsize=${10 * 1024 * 1024}:${10 * 1024 * 1024}`, '--ulimit', 'nofile=1024:1024',
    '--ulimit', 'cpu=5:5',
    '-e', 'HOME=/work', '-e', 'TMPDIR=/tmp', '-e', 'LANG=C.UTF-8', '-e', 'FOO=bar',
    '-v', '/data/runs/abc:/work', '-w', '/work',
    'kiln/python:3', 'python3', 'main.py',
  ]);
});

test('dockerArgs passes --runtime only when a runtime is named', () => {
  const base = { name: 'n', workdir: '/w', image: 'img', cmd: ['x'] };
  assert.equal(dockerArgs(base).includes('--runtime'), false);
  assert.equal(dockerArgs({ ...base, runtime: '' }).includes('--runtime'), false);
  const args = dockerArgs({ ...base, runtime: 'runsc' });
  assert.equal(args[args.indexOf('--runtime') + 1], 'runsc');
});

test('dockerArgs falls back to the default memory cap when memMb is null', () => {
  const args = dockerArgs({ name: 'n', workdir: '/w', image: 'img', cmd: ['go'] });
  assert.equal(args[args.indexOf('--memory') + 1], '1024m');
  assert.equal(args.some((a) => a.startsWith('cpu=')), false);
});

test('blockedAncestor finds a folder the sandbox user cannot enter', { skip: process.platform === 'win32' && 'Windows has no POSIX mode bits; the product only calls it as root' }, async () => {
  const { blockedAncestor } = await import('./sandbox.js');
  const { mkdtempSync, mkdirSync, chmodSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const base = mkdtempSync(join(tmpdir(), 'kiln-blk-'));
  try {
    chmodSync(base, 0o755);
    mkdirSync(join(base, 'private/data'), { recursive: true });
    chmodSync(join(base, 'private'), 0o700);
    assert.equal(blockedAncestor(join(base, 'private/data')), join(base, 'private'));
    chmodSync(join(base, 'private'), 0o755);
    assert.equal(blockedAncestor(join(base, 'private/data/not-yet')), null);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('sweepRunDirs removes only run folders older than the age limit', async (t) => {
  const { sweepRunDirs } = await import('./sandbox.js');
  const { mkdir, utimes, writeFile } = await import('node:fs/promises');
  const data = await mkdtemp(path.join(tmpdir(), 'kiln-sweep-'));
  t.after(() => rm(data, { recursive: true, force: true }));
  assert.equal(await sweepRunDirs(data, 1000), 0); // no runs folder yet
  const old = path.join(data, 'runs', 'old');
  const fresh = path.join(data, 'runs', 'fresh');
  await mkdir(path.join(old, 'sub'), { recursive: true });
  await writeFile(path.join(old, 'sub', 'a.txt'), 'x');
  await mkdir(fresh, { recursive: true });
  const past = new Date(Date.now() - 10 * 24 * 3600 * 1000);
  await utimes(old, past, past);
  assert.equal(await sweepRunDirs(data, 2 * 24 * 3600 * 1000), 1);
  assert.deepEqual(await readdir(path.join(data, 'runs')), ['fresh']);
});
