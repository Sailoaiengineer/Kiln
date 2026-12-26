import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { detectSandbox, startLocalServer } from '../server-host.js';

const isWindows = process.platform === 'win32';

async function tempDir(prefix) {
  return mkdtemp(join(tmpdir(), prefix));
}

// A minimal built web app: only index.html is needed for the server to start.
async function fakeDist(root) {
  const dist = join(root, 'dist');
  await mkdir(dist, { recursive: true });
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>Kiln test</title><p>kiln-test-page</p>');
  return dist;
}

async function withTemp(fn) {
  const root = await tempDir('kiln-host-');
  try {
    return await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('starts on a random loopback port, serves health and the web app', () => withTemp(async (root) => {
  const dataRoot = join(root, 'kiln');
  const server = await startLocalServer({ dataRoot, distDir: await fakeDist(root), sandbox: 'process', log: () => {} });
  try {
    assert.equal(server.sandbox, 'process');
    assert.equal(server.url, `http://127.0.0.1:${server.port}`);
    assert.ok(server.port > 0 && server.port < 65536);

    const health = await fetch(`${server.url}/api/health`);
    assert.equal(health.status, 200);
    const body = await health.json();
    assert.equal(body.ok, true);
    assert.equal(typeof body.version, 'string');

    const page = await fetch(`${server.url}/`);
    assert.match(await page.text(), /kiln-test-page/);

    assert.ok((await stat(join(dataRoot, 'kiln.db'))).isFile());
    assert.ok((await stat(join(dataRoot, 'data'))).isDirectory());
  } finally {
    await server.close();
  }
}));

test('secret key is created once with mode 0600 and reused on the next start', () => withTemp(async (root) => {
  const dataRoot = join(root, 'kiln');
  const distDir = await fakeDist(root);
  const first = await startLocalServer({ dataRoot, distDir, sandbox: 'process', log: () => {} });
  const key1 = await readFile(join(dataRoot, 'secret.key'), 'utf8');
  await first.close();
  assert.match(key1, /^[0-9a-f]{64}$/);
  if (!isWindows) assert.equal((await stat(join(dataRoot, 'secret.key'))).mode & 0o777, 0o600);

  const second = await startLocalServer({ dataRoot, distDir, sandbox: 'process', log: () => {} });
  try {
    assert.equal(await readFile(join(dataRoot, 'secret.key'), 'utf8'), key1);
  } finally {
    await second.close();
  }
}));

test('a corrupt secret key is an error and is not regenerated', () => withTemp(async (root) => {
  const dataRoot = join(root, 'kiln');
  await mkdir(dataRoot, { recursive: true });
  await writeFile(join(dataRoot, 'secret.key'), 'not-a-key');
  await assert.rejects(
    startLocalServer({ dataRoot, distDir: await fakeDist(root), sandbox: 'process', log: () => {} }),
    /secret key file is corrupt/,
  );
  assert.equal(await readFile(join(dataRoot, 'secret.key'), 'utf8'), 'not-a-key');
}));

test('a missing web build is a clear error that names npm run build', () => withTemp(async (root) => {
  const dataRoot = join(root, 'kiln');
  const emptyDist = join(root, 'dist-missing');
  await mkdir(emptyDist, { recursive: true });
  await assert.rejects(
    startLocalServer({ dataRoot, distDir: emptyDist, sandbox: 'process', log: () => {} }),
    (e) => /npm run build/.test(e.message) && e.message.includes('index.html'),
  );
  await assert.rejects(stat(join(dataRoot, 'kiln.db')), { code: 'ENOENT' });
}));

test('two running servers get different random ports', () => withTemp(async (root) => {
  const distDir = await fakeDist(root);
  const a = await startLocalServer({ dataRoot: join(root, 'a'), distDir, sandbox: 'process', log: () => {} });
  const b = await startLocalServer({ dataRoot: join(root, 'b'), distDir, sandbox: 'process', log: () => {} });
  try {
    assert.notEqual(a.port, b.port);
    assert.equal((await fetch(`${b.url}/api/health`)).status, 200);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}));

test('the preferred port is reused when free, and a busy one falls back to another port', () => withTemp(async (root) => {
  const distDir = await fakeDist(root);
  const dataRoot = join(root, 'kiln');
  const first = await startLocalServer({ dataRoot, distDir, sandbox: 'process', log: () => {} });
  const port = first.port;
  await first.close();
  const again = await startLocalServer({ dataRoot, distDir, sandbox: 'process', port, log: () => {} });
  try {
    assert.equal(again.port, port);
    assert.equal(again.url, `http://127.0.0.1:${port}`);
  } finally {
    await again.close();
  }

  const busy = net.createServer();
  await new Promise((done, fail) => { busy.once('error', fail); busy.listen(port, '127.0.0.1', done); });
  try {
    const fallback = await startLocalServer({ dataRoot, distDir, sandbox: 'process', port, log: () => {} });
    try {
      assert.notEqual(fallback.port, port);
      assert.equal((await fetch(`${fallback.url}/api/health`)).status, 200);
    } finally {
      await fallback.close();
    }
  } finally {
    await new Promise((done) => busy.close(done));
  }
}));

test('close stops the server and can be called twice', () => withTemp(async (root) => {
  const server = await startLocalServer({ dataRoot: join(root, 'kiln'), distDir: await fakeDist(root), sandbox: 'process', log: () => {} });
  assert.equal((await fetch(`${server.url}/api/health`)).status, 200);
  await server.close();
  await server.close();
  await assert.rejects(fetch(`${server.url}/api/health`), (e) => e instanceof TypeError);
}));

test('local process mode lets the owner run code and refuses a member run and terminal sharing', () => withTemp(async (root) => {
  const dataRoot = join(root, 'kiln');
  const server = await startLocalServer({ dataRoot, distDir: await fakeDist(root), sandbox: 'process', log: () => {} });
  try {
    const signup = async (email, name) => {
      const r = await fetch(`${server.url}/api/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, name, password: 'password12' }) });
      return r.json();
    };
    const api = async (method, path, token, body) => {
      const r = await fetch(server.url + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, data: await r.json() };
    };
    const owner = await signup('owner@ex.com', 'Owner');
    const member = await signup('member@ex.com', 'Member');
    const project = (await api('POST', '/api/projects', owner.token, { name: 'TeamApp' })).data;
    const invite = (await api('POST', `/api/projects/${project.id}/invites`, owner.token, { role: 'Editor' })).data;
    assert.equal((await api('POST', `/api/invites/${invite.token}/accept`, member.token)).status, 200);

    const open = (token) => new Promise((resolve, reject) => {
      const ws = new WebSocket(`${server.url.replace('http', 'ws')}/ws?token=${token}`);
      ws.addEventListener('open', () => resolve(ws));
      ws.addEventListener('error', reject);
    });
    const request = (ws, msg) => new Promise((resolve) => {
      const id = '1';
      const onMsg = (ev) => {
        const m = JSON.parse(String(ev.data));
        if (m.id === id) { ws.removeEventListener('message', onMsg); resolve(m); }
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ ...msg, id }));
    });

    const ownerWs = await open(owner.token);
    const memberWs = await open(member.token);
    const ownerRun = await request(ownerWs, { t: 'run.start', projectId: project.id, entry: 'main.py' });
    assert.equal(ownerRun.t, 'run.start.ok', JSON.stringify(ownerRun));
    const memberRun = await request(memberWs, { t: 'run.start', projectId: project.id, entry: 'main.py' });
    assert.equal(memberRun.status, 403);
    const term = await request(ownerWs, { t: 'term.open', projectId: project.id, cols: 80, rows: 24 });
    assert.equal(term.t, 'term.open.ok');
    const shared = await request(ownerWs, { t: 'term.share', termId: term.termId, mode: 'view' });
    assert.equal(shared.status, 403);
    const memberPersonal = (await api('POST', '/api/projects/personal', member.token)).data;
    const memberOwnRun = await request(memberWs, { t: 'run.start', projectId: memberPersonal.id, entry: 'main.py' });
    assert.equal(memberOwnRun.status, 403);
    const memberTerm = await request(memberWs, { t: 'term.open', projectId: memberPersonal.id, cols: 80, rows: 24 });
    assert.equal(memberTerm.status, 403);
    ownerWs.close(); memberWs.close();
  } finally {
    await server.close();
  }
}));

test('an unknown sandbox value is rejected before anything starts', () => withTemp(async (root) => {
  await assert.rejects(
    startLocalServer({ dataRoot: join(root, 'kiln'), distDir: await fakeDist(root), sandbox: 'vm', log: () => {} }),
    /sandbox must be 'docker' or 'process'/,
  );
}));

test('detectSandbox is process when docker is missing, docker when its info command succeeds', { skip: isWindows }, () => withTemp(async (root) => {
  assert.equal(await detectSandbox({ command: join(root, 'no-such-docker') }), 'process');

  const ok = join(root, 'docker-ok');
  await writeFile(ok, '#!/bin/sh\nexit 0\n');
  await chmod(ok, 0o755);
  assert.equal(await detectSandbox({ command: ok }), 'docker');

  const slow = join(root, 'docker-slow');
  await writeFile(slow, '#!/bin/sh\nexec sleep 5\n');
  await chmod(slow, 0o755);
  assert.equal(await detectSandbox({ command: slow, timeoutMs: 300 }), 'process');
}));

test('sign-in keys saved in the app turn the provider on at once and survive a restart; secrets never leave', () => withTemp(async (root) => {
  const dataRoot = join(root, 'kiln');
  const distDir = await fakeDist(root);
  const providers = async (url) => (await fetch(`${url}/api/auth/providers`)).json();
  const first = await startLocalServer({ dataRoot, distDir, sandbox: 'process', log: () => {} });
  try {
    assert.equal((await providers(first.url)).google, false);
    await assert.rejects(first.setOAuth('google', 'x', 'y'), /Client ID/);
    await first.setOAuth('google', '123-abc.apps.googleusercontent.com', 'GOCSPX-secret_value');
    assert.equal((await providers(first.url)).google, true);
    const status = first.oauthStatus();
    assert.deepEqual(status.google, { configured: true, callback: `${first.url}/api/auth/oauth/google/callback` });
    assert.equal(JSON.stringify(status).includes('GOCSPX'), false);
    if (process.platform !== 'win32') assert.equal((await stat(join(dataRoot, 'oauth.json'))).mode & 0o777, 0o600);
  } finally {
    await first.close();
  }
  const second = await startLocalServer({ dataRoot, distDir, sandbox: 'process', log: () => {} });
  try {
    assert.equal((await providers(second.url)).google, true);
    assert.equal((await fetch(`${second.url}/api/github/oauth/start`)).status, 404, 'repo-connect OAuth stays off: its route is not mounted');
  } finally {
    await second.close();
  }
}));
