import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeEngine, setEnv, starts } from '../../server/test/fake-engine.js';
import { startLocalServer } from '../server-host.js';

// Same settings desktop/main.js ensureLocal() passes, with temp folders in place of the real ones.
async function setup(engineDir) {
  const root = await mkdtemp(join(tmpdir(), 'kiln-host-'));
  const dist = join(root, 'dist');
  await mkdir(dist, { recursive: true });
  await writeFile(join(dist, 'index.html'), '<!doctype html><p>test</p>');
  const extHost = { engineDir, dataDir: join(root, 'userData', 'extensions'), projectsDir: join(root, 'Kiln Projects') };
  const server = await startLocalServer({ dataRoot: join(root, 'kiln'), distDir: dist, sandbox: 'process', log: () => {}, extHost });
  return { root, server, extHost };
}

async function api(server, method, path, body, token) {
  const r = await fetch(server.url + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => null) };
}

async function signedInProject(server) {
  const su = await api(server, 'POST', '/api/auth/signup', { email: 'alex@example.test', name: 'Alex', password: 'long enough pw' });
  assert.equal(su.status, 200, JSON.stringify(su.data));
  const pr = await api(server, 'POST', '/api/projects', { name: 'Demo' }, su.data.token);
  assert.equal(pr.status, 200, JSON.stringify(pr.data));
  return { token: su.data.token, id: pr.data.id };
}

test('the desktop settings reach the server: the engine starts from engineDir, and its folder and token land in the desktop folders', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'kiln-host-engine-'));
  const record = join(scratch, 'starts.jsonl');
  const restore = setEnv({ FAKE_ENGINE_RECORD: record });
  const { root, server, extHost } = await setup(await fakeEngine(scratch));
  try {
    const { token, id } = await signedInProject(server);
    assert.equal(server.engineOrigin(), null, 'no engine origin before the engine starts');
    const r = await api(server, 'POST', `/api/projects/${id}/exthost`, {}, token);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(server.engineOrigin(), `http://${r.data.authority}`, 'the desktop app learns the engine origin (for its CORS header)');
    assert.match(server.engineOrigin(), /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(r.data.folder.startsWith(extHost.projectsDir + (process.platform === 'win32' ? '\\' : '/')), `folder ${r.data.folder}`);
    assert.ok(existsSync(r.data.folder));
    assert.equal(r.data.commit, 'c0ffee');
    const started = await starts(record);
    assert.equal(started.length, 1);
    assert.equal(started[0].args[started[0].args.indexOf('--connection-token-file') + 1], join(extHost.dataDir, 'token'));
    assert.equal(started[0].args[started[0].args.indexOf('--server-data-dir') + 1], join(extHost.dataDir, 'data'));
  } finally {
    await server.close();
    restore();
    await rm(root, { recursive: true, force: true, maxRetries: 10 }).catch(() => {});
    await rm(scratch, { recursive: true, force: true, maxRetries: 10 }).catch(() => {});
  }
});

test('with no engine installed the server still starts, and the extensions route says the engine is missing', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'kiln-host-none-'));
  const { root, server, extHost } = await setup(join(scratch, 'no-engine-here'));
  try {
    assert.equal((await fetch(`${server.url}/api/health`)).status, 200);
    const { token, id } = await signedInProject(server);
    const r = await api(server, 'POST', `/api/projects/${id}/exthost`, {}, token);
    assert.equal(r.status, 503, JSON.stringify(r.data));
    assert.match(JSON.stringify(r.data), /extension engine is missing/);
    assert.equal(server.engineOrigin(), null);
    assert.equal(existsSync(join(extHost.dataDir, 'token')), false, 'no token is written without an engine');
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10 }).catch(() => {});
    await rm(scratch, { recursive: true, force: true, maxRetries: 10 }).catch(() => {});
  }
});
