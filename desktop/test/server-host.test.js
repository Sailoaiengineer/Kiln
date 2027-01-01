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

// Windows refuses ports inside its excluded ranges with EACCES, and those ranges move at each restart.
test('a saved port the system refuses (EACCES) falls back to another port', () => withTemp(async (root) => {
  const refused = 1; // listen() is faked for this port only, so the test also runs as root
  const realListen = net.Server.prototype.listen;
  net.Server.prototype.listen = function (port, ...rest) {
    if (port === refused) {
      const err = Object.assign(new Error(`listen EACCES: permission denied 127.0.0.1:${port}`), { code: 'EACCES' });
      process.nextTick(() => this.emit('error', err));
      return this;
    }
    return realListen.call(this, port, ...rest);
  };
  try {
    const server = await startLocalServer({ dataRoot: join(root, 'kiln'), distDir: await fakeDist(root), sandbox: 'process', port: refused, log: () => {} });
    try {
      assert.notEqual(server.port, refused);
      assert.equal((await fetch(`${server.url}/api/health`)).status, 200);
    } finally {
      await server.close();
    }
  } finally {
    net.Server.prototype.listen = realListen;
  }
}));

test('close stops the server and can be called twice', () => withTemp(async (root) => {
  const server = await startLocalServer({ dataRoot: join(root, 'kiln'), distDir: await fakeDist(root), sandbox: 'process', log: () => {} });
  assert.equal((await fetch(`${server.url}/api/health`)).status, 200);
  await server.close();
  await server.close();
  await assert.rejects(fetch(`${server.url}/api/health`), (e) => e instanceof TypeError);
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

test('local sign-in: the issued secret opens the local account once, and the secret is never kept', () => withTemp(async (root) => {
  const dataRoot = join(root, 'kiln');
  const logs = [];
  const server = await startLocalServer({ dataRoot, distDir: await fakeDist(root), sandbox: 'process', log: (...a) => logs.push(a) });
  try {
    const secret = server.issueLocalSecret();
    assert.match(secret, /^[\w-]{43}$/);
    const claim = (value) => fetch(`${server.url}/api/auth/local`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: value }),
    });
    assert.equal((await claim('not-the-secret')).status, 401);
    const ok = await claim(secret);
    assert.equal(ok.status, 200);
    const { token, user } = await ok.json();
    assert.equal(user.local, true);
    assert.equal((await fetch(`${server.url}/api/auth/me`, { headers: { authorization: `Bearer ${token}` } })).status, 200);
    assert.equal((await claim(secret)).status, 401, 'a used secret is refused');
    assert.notEqual(server.issueLocalSecret(), secret, 'each request gets a new secret');
    assert.equal((await readFile(join(dataRoot, 'kiln.db'))).includes(secret), false, 'the secret is not in the database file');
    assert.equal(JSON.stringify(logs).includes(secret), false, 'the secret is not logged');
  } finally {
    await server.close();
  }
}));

test('the folder endpoint exists only when the local server is started with folderLocal', () => withTemp(async (root) => {
  const distDir = await fakeDist(root);
  const off = await startLocalServer({ dataRoot: join(root, 'off'), distDir, sandbox: 'process', log: () => {} });
  const on = await startLocalServer({ dataRoot: join(root, 'on'), distDir, sandbox: 'process', folderLocal: true, log: () => {} });
  try {
    // No account: the route itself answers 401 when present and 404 when absent.
    const post = (s) => fetch(`${s.url}/api/folder/open`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal((await post(off)).status, 404);
    assert.equal((await post(on)).status, 401);
  } finally {
    await off.close();
    await on.close();
  }
}));
