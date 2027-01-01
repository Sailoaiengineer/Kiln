import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fakeEngine, setEnv, starts } from '../../test/fake-engine.js';
import { boot, makeUser, makeProject } from '../../test/helpers.js';

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('one engine serves every request, gets no Kiln, Electron or VS Code variables, and is stopped with the server', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-engine-'));
  const dataDir = join(dir, 'ext'), record = join(dir, 'starts.jsonl');
  const restore = setEnv({ KILN_TEST_LEAK: '1', ELECTRON_RUN_AS_NODE: '1', VSCODE_PID: '1', FAKE_ENGINE_RECORD: record });
  const t = await boot({ extHost: { engineDir: await fakeEngine(dir), dataDir, projectsDir: join(dir, 'projects') } });
  let pid;
  try {
    const owner = makeUser(t.ctx.db, 'Alex');
    const projectId = makeProject(t.ctx.db, owner.user.id);
    const a = await t.api('POST', `/api/projects/${projectId}/exthost`, {}, owner.token);
    const b = await t.api('POST', `/api/projects/${projectId}/exthost`, {}, owner.token);
    assert.equal(a.status, 200, JSON.stringify(a.data));
    assert.match(a.data.token, /^[0-9a-f]{64}$/);
    assert.equal(b.data.token, a.data.token, 'the second request reuses the running engine');
    assert.equal(a.data.commit, 'c0ffee');
    assert.equal(a.data.quality, 'stable');
    assert.equal(await readFile(join(dataDir, 'token'), 'utf8'), a.data.token);
    if (process.platform !== 'win32') assert.equal((await stat(join(dataDir, 'token'))).mode & 0o777, 0o600);

    const [s] = await starts(record);
    assert.equal((await starts(record)).length, 1, 'one start for two requests');
    pid = s.pid;
    assert.deepEqual(s.leaked, [], 'the engine must not inherit Kiln, Electron or VS Code variables');
    const i = s.args.indexOf('--connection-token-file');
    assert.ok(i > 0 && s.args[i + 1] === join(dataDir, 'token'), 'the token goes by file, not on the command line');
    assert.equal(s.args[s.args.indexOf('--host') + 1], '127.0.0.1');
    assert.ok(alive(pid));
  } finally {
    await t.close();
    restore();
  }
  assert.equal(existsSync(join(dataDir, 'token')), false, 'the token file is removed on close');
  for (let i = 0; i < 20 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(alive(pid), false, 'the engine process is gone after close');
  await rm(dir, { recursive: true, force: true, maxRetries: 10 }).catch(() => {});
});

test('a project folder is named from the project, keeps its folder after a rename, and falls back to "project"', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-engine-'));
  const restore = setEnv({ FAKE_ENGINE_RECORD: join(dir, 'starts.jsonl') });
  const projectsDir = join(dir, 'projects');
  const t = await boot({ extHost: { engineDir: await fakeEngine(dir), dataDir: join(dir, 'ext'), projectsDir } });
  try {
    const owner = makeUser(t.ctx.db, 'Alex');
    const pid = makeProject(t.ctx.db, owner.user.id, 'My <App>: v2?');
    const first = await t.api('POST', `/api/projects/${pid}/exthost`, {}, owner.token);
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(basename(first.data.folder), `My App v2-${pid}`);
    assert.ok(existsSync(first.data.folder), 'the folder is created on disk');

    assert.equal((await t.api('PATCH', `/api/projects/${pid}`, { name: 'Renamed' }, owner.token)).status, 200);
    const second = await t.api('POST', `/api/projects/${pid}/exthost`, {}, owner.token);
    assert.equal(second.data.folder, first.data.folder, 'a rename must not start a second folder for the same files');
    assert.deepEqual(await readdir(projectsDir), [basename(first.data.folder)]);

    const symbols = makeProject(t.ctx.db, owner.user.id, '???');
    const third = await t.api('POST', `/api/projects/${symbols}/exthost`, {}, owner.token);
    assert.equal(basename(third.data.folder), `project-${symbols}`);
  } finally {
    await t.close();
    restore();
  }
});

test('an engine that stops while starting is a 503, and the next request starts a new one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-engine-'));
  const record = join(dir, 'starts.jsonl');
  const restore = setEnv({ FAKE_ENGINE_RECORD: record, FAKE_ENGINE_MODE: 'exit' });
  const t = await boot({ extHost: { engineDir: await fakeEngine(dir), dataDir: join(dir, 'ext'), projectsDir: join(dir, 'projects') } });
  try {
    const owner = makeUser(t.ctx.db, 'Alex');
    const pid = makeProject(t.ctx.db, owner.user.id);
    const failed = await t.api('POST', `/api/projects/${pid}/exthost`, {}, owner.token);
    assert.equal(failed.status, 503);
    assert.match(failed.data.error ?? JSON.stringify(failed.data), /Extensions could not start: the engine stopped \(exit code 3\)\. Details: .*engine\.log/);
    const saved = await readFile(join(dir, 'ext', 'engine.log'), 'utf8');
    assert.match(saved, /Cannot find module 'fake-missing'/, 'the engine\'s own error is kept in engine.log');

    process.env.FAKE_ENGINE_MODE = '';
    const ok = await t.api('POST', `/api/projects/${pid}/exthost`, {}, owner.token);
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal((await starts(record)).length, 2, 'the failed start was not cached');
  } finally {
    await t.close();
    restore();
    await rm(dir, { recursive: true, force: true, maxRetries: 10 }).catch(() => {});
  }
});

test('an engine that ends by itself is logged with its exit code; one Kiln stops is not', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-engine-'));
  const record = join(dir, 'starts.jsonl');
  const restore = setEnv({ FAKE_ENGINE_RECORD: record });
  const logs = [];
  const t = await boot({ log: (...a) => logs.push(a.join(' ')), extHost: { engineDir: await fakeEngine(dir), dataDir: join(dir, 'ext'), projectsDir: join(dir, 'projects') } });
  try {
    const owner = makeUser(t.ctx.db, 'Alex');
    const pid = makeProject(t.ctx.db, owner.user.id);
    assert.equal((await t.api('POST', `/api/projects/${pid}/exthost`, {}, owner.token)).status, 200);
    const [s] = await starts(record);
    process.kill(s.pid, 'SIGTERM');
    for (let i = 0; i < 50 && !logs.some((l) => l.includes('exited by itself')); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(logs.some((l) => /^warn extension engine exited by itself \(code/.test(l)), logs.join('\n'));
    logs.length = 0;
    assert.equal((await t.api('POST', `/api/projects/${pid}/exthost`, {}, owner.token)).status, 200, 'a new engine starts');
  } finally {
    await t.close();
    restore();
    await rm(dir, { recursive: true, force: true, maxRetries: 10 }).catch(() => {});
  }
  assert.equal(logs.filter((l) => l.includes('exited by itself')).length, 0, 'stopping with Kiln is not logged as an exit by itself');
});

// The mirror's last pass runs when Kiln quits. It must land in the database: sync closes after the modules that write into
// project documents. Before, sync closed first, the last pass went into a doc that was never stored, and the next start saw
// the disk match the saved hash and wrote the old text back over the disk file.
test('a disk edit caught by the last pass at quit is stored, not undone at the next start', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-engine-'));
  const restore = setEnv({ FAKE_ENGINE_RECORD: join(dir, 'starts.jsonl') });
  const extHost = { engineDir: await fakeEngine(dir), dataDir: join(dir, 'ext'), projectsDir: join(dir, 'projects') };
  const dbPath = join(dir, 'kiln.db');
  let pid, folder;
  const t = await boot({ dbPath, extHost });
  try {
    const owner = makeUser(t.ctx.db, 'Alex');
    pid = makeProject(t.ctx.db, owner.user.id);
    await t.ctx.services.sync.writeFile(pid, 'a.txt', 'old\n');
    const r = await t.api('POST', `/api/projects/${pid}/exthost`, {}, owner.token);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    folder = r.data.folder;
    for (let i = 0; i < 50 && !existsSync(join(folder, 'a.txt')); i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(await readFile(join(folder, 'a.txt'), 'utf8'), 'old\n');
    await new Promise((res) => setTimeout(res, 300)); // the first pass is done
    await writeFile(join(folder, 'a.txt'), 'new\n'); // an extension saves just before Kiln quits
  } finally {
    await t.close();
  }
  const again = await boot({ dbPath });
  try {
    assert.equal((await again.ctx.services.sync.getProjectFiles(pid)).get('a.txt'), 'new\n');
  } finally {
    await again.close();
    restore();
    await rm(dir, { recursive: true, force: true, maxRetries: 10 }).catch(() => {});
  }
});
