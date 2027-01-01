import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { APITESTER_MIGRATION, checkRequest, createSaved, send } from './apitester.js';

// A real local server: echoes the request as JSON, sends a picture, redirects, and a big body.
async function server() {
  const s = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/old') { res.writeHead(302, { location: '/echo' }); return res.end(); }
      if (req.url === '/pic') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from([137, 80, 78, 71])); }
      if (req.url === '/big') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('x'.repeat(3 << 20)); }
      res.writeHead(req.url === '/missing' ? 404 : 201, { 'content-type': 'application/json', 'x-kind': 'echo' });
      res.end(JSON.stringify({ method: req.method, url: req.url, token: req.headers['x-token'] ?? null, body }));
    });
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${s.address().port}`, close: () => new Promise((r) => s.close(r)) };
}

test('send: method, headers and body go out; status, headers, body and time come back', async () => {
  const s = await server();
  try {
    const r = await send({ method: 'post', url: `${s.base}/echo`, headers: [['X-Token', 'abc'], ['', 'skipped']], body: '{"a":1}' });
    assert.equal(r.status, 201);
    assert.deepEqual(JSON.parse(r.body), { method: 'POST', url: '/echo', token: 'abc', body: '{"a":1}' });
    assert.ok(r.headers.some(([k, v]) => k === 'x-kind' && v === 'echo'));
    assert.equal(typeof r.ms, 'number');
    assert.equal(r.size, r.body.length);
    assert.equal((await send({ method: 'GET', url: `${s.base}/missing` })).status, 404, 'an error status is still an answer');
    const moved = await send({ method: 'GET', url: `${s.base}/old` });
    assert.equal(moved.redirected, true); assert.match(moved.url, /\/echo$/);
    const pic = await send({ method: 'GET', url: `${s.base}/pic` });
    assert.equal(pic.body, null, 'a picture is not shown as text'); assert.equal(pic.size, 4);
    const big = await send({ method: 'GET', url: `${s.base}/big` });
    assert.equal(big.truncated, true); assert.equal(big.body.length, 2 << 20);
  } finally { await s.close(); }
});

test('send: nothing listening, and a timeout, are plain sentences', async () => {
  const s = await server(); const dead = s.base; await s.close();
  assert.match((await send({ method: 'GET', url: dead })).error, /Nothing is listening/);
  const slow = () => new Promise((_, no) => { const e = new Error('t'); e.name = 'TimeoutError'; no(e); });
  assert.match((await send({ method: 'GET', url: 'http://x.test/' }, slow)).error, /No answer in 30 seconds/);
});

test('checkRequest refuses what cannot be sent', () => {
  for (const bad of [{ method: 'FETCH', url: 'http://a/' }, { method: 'GET', url: 'localhost:3000' }, { method: 'GET', url: 'file:///etc/passwd' },
    { method: 'GET', url: 'http://a/', headers: [['Bad Name', 'x']] }, { method: 'GET', url: 'http://a/', headers: [['X', 'a\r\nInjected: 1']] },
    { method: 'GET', url: 'http://a/', body: 'x' }, { method: 'POST', url: 'http://a/', body: 'x'.repeat((1 << 20) + 1) }]) {
    assert.throws(() => checkRequest(bad), (e) => e.status === 400, JSON.stringify(bad).slice(0, 80));
  }
});

test('saved requests are per project, by name, and replaced when saved again', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY); INSERT INTO projects VALUES ('p1'), ('p2');");
  db.exec(APITESTER_MIGRATION.sql);
  const saved = createSaved(db);
  saved.save('p1', { name: 'Login', method: 'POST', url: 'http://localhost:3000/login', headers: [['Content-Type', 'application/json']], body: '{}' });
  saved.save('p1', { name: 'health', method: 'GET', url: 'http://localhost:3000/health' });
  const again = saved.save('p1', { name: 'Login', method: 'PUT', url: 'http://localhost:3000/login' });
  assert.deepEqual(again.requests.map((r) => [r.name, r.method]), [['health', 'GET'], ['Login', 'PUT']]);
  assert.deepEqual(saved.list('p2').requests, [], 'another folder has its own list');
  assert.deepEqual(saved.remove('p1', 'health').requests.map((r) => r.name), ['Login']);
  assert.throws(() => saved.save('p1', { name: ' ', method: 'GET', url: 'http://a/' }), /name/);
});

test('send: a body that breaks off half way keeps what arrived instead of failing the request', async () => {
  const { promise: hold, resolve } = Promise.withResolvers();
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.write('first part ');
    setTimeout(() => res.destroy(), 50); // the connection drops before the body ends
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const r = await send({ method: 'GET', url: `http://127.0.0.1:${server.address().port}/` });
    assert.equal(r.status, 200);
    assert.equal(r.body, 'first part ');
    assert.equal(r.truncated, true);
    assert.match(r.bodyError, /stopped arriving/);
  } finally { resolve(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await hold; }
});
