import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRouter, clientIp, send, HttpError } from './http.js';
import { loadConfig } from './config.js';

// A bare router on a real socket: routes below are registered per test, `x-user` header stands in for auth.
async function serve(config, register) {
  const router = createRouter();
  register(router);
  const cfg = loadConfig({ dataDir: mkdtempSync(join(tmpdir(), 'kiln-http-')), ...config });
  const ctx = { config: cfg, log: () => {} };
  const auth = (req) => (req.headers['x-user'] ? { id: req.headers['x-user'] } : null);
  const server = createServer(async (req, res) => {
    if (!(await router.handle(req, res, ctx, auth))) send(res, 404, { error: 'Not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

const json = (r) => r.text().then((t) => (t ? JSON.parse(t) : null));

test('clientIp uses the socket address unless trustProxy is on, then the rightmost X-Forwarded-For entry', () => {
  const req = (xff) => ({ socket: { remoteAddress: '10.0.0.5' }, headers: xff === undefined ? {} : { 'x-forwarded-for': xff } });
  assert.equal(clientIp(req('1.2.3.4'), { trustProxy: false }), '10.0.0.5');
  assert.equal(clientIp(req('1.2.3.4'), {}), '10.0.0.5');
  assert.equal(clientIp(req('6.6.6.6, 1.2.3.4'), { trustProxy: true }), '1.2.3.4', 'the proxy appends the client it saw last');
  assert.equal(clientIp(req('6.6.6.6 , 1.2.3.4 ,'), { trustProxy: true }), '1.2.3.4', 'spacing and empty hops are ignored');
  assert.equal(clientIp(req(undefined), { trustProxy: true }), '10.0.0.5', 'no header falls back to the socket');
});

test('every /api response carries nosniff, no-referrer and DENY framing headers, including unknown routes', async () => {
  const s = await serve({}, (r) => r.get('/api/ping', () => ({ ok: true }), { public: true }));
  try {
    for (const path of ['/api/ping', '/api/missing']) {
      const r = await fetch(s.base + path);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff', path);
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer', path);
      assert.equal(r.headers.get('x-frame-options'), 'DENY', path);
    }
  } finally { await s.close(); }
});

test('JSON routes answer 415 for a non-JSON body; an empty body or a JSON charset is fine', async () => {
  const s = await serve({}, (r) => {
    r.post('/api/echo', ({ body }) => ({ body }), { public: true });
    r.post('/api/raw', ({ body }) => ({ length: body.length }), { public: true, raw: true, limit: 1024 });
  });
  try {
    const post = (path, type, body) => fetch(s.base + path, { method: 'POST', headers: type ? { 'content-type': type } : {}, body });
    const wrong = await post('/api/echo', 'text/plain', '{"a":1}');
    assert.equal(wrong.status, 415);
    assert.match((await json(wrong)).error, /application\/json/);
    assert.equal((await post('/api/echo', 'application/x-www-form-urlencoded', 'a=1')).status, 415);
    assert.equal((await post('/api/echo', 'application/json; charset=utf-8', '{"a":1}')).status, 200);
    assert.deepEqual((await json(await post('/api/echo', null, ''))).body, {}, 'an empty body needs no type');
    assert.equal((await post('/api/raw', 'application/octet-stream', 'bytes')).status, 200, 'raw routes take any type');
  } finally { await s.close(); }
});

test('__proto__ keys in a JSON body are dropped, so nothing merged later can pollute a prototype', async () => {
  const s = await serve({}, (r) => r.post('/api/echo', ({ body }) => ({ body, proto: Object.getPrototypeOf(body) === Object.prototype }), { public: true }));
  try {
    const r = await fetch(`${s.base}/api/echo`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"__proto__":{"polluted":"yes"},"name":"x"}',
    });
    const out = await json(r);
    assert.deepEqual(out.body, { name: 'x' });
    assert.equal(out.proto, true);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.hasOwn(out.body, '__proto__'), false);
  } finally { await s.close(); }
});

test('opts.check refuses before the body is read: the answer arrives while the body is still unsent', { timeout: 5000 }, async () => {
  let handled = false;
  const s = await serve({}, (r) => r.post('/api/up', () => { handled = true; return { ok: true }; },
    { raw: true, limit: 20 * 1024 * 1024, check: () => { throw new HttpError(404, 'Project not found'); } }));
  try {
    const status = await new Promise((resolve, reject) => {
      const req = request(`${s.base}/api/up`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'content-length': 20 * 1024 * 1024, 'x-user': 'u1' } });
      req.on('error', reject);
      req.on('response', (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.write(Buffer.alloc(1024)); // 20 MB promised, 1 KB sent and never finished
    });
    assert.equal(status, 404);
    assert.equal(handled, false);
  } finally { await s.close(); }
});

test('bodies over the limit get 413 and invalid JSON gets 400', async () => {
  const s = await serve({}, (r) => r.post('/api/echo', () => ({ ok: true }), { public: true }));
  try {
    const big = `{"s":"${'x'.repeat(1024 * 1024)}"}`;
    const r = await fetch(`${s.base}/api/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: big });
    assert.equal(r.status, 413);
    const bad = await fetch(`${s.base}/api/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
    assert.equal(bad.status, 400);
  } finally { await s.close(); }
});

test('the global per-IP limit answers 429 JSON with Retry-After in seconds', async () => {
  const s = await serve({ rateLimit: { ipPerMin: 3, writesPerMin: 240 } }, (r) => r.get('/api/ping', () => ({ ok: true }), { public: true }));
  try {
    for (let i = 0; i < 3; i++) assert.equal((await fetch(`${s.base}/api/ping`)).status, 200);
    const r = await fetch(`${s.base}/api/ping`);
    assert.equal(r.status, 429);
    assert.match(r.headers.get('content-type'), /application\/json/);
    const secs = Number(r.headers.get('retry-after'));
    assert.ok(Number.isInteger(secs) && secs >= 1 && secs <= 60, `retry-after ${r.headers.get('retry-after')}`);
    assert.match((await json(r)).error, /Too many requests/);
    assert.equal(r.headers.get('x-frame-options'), 'DENY', '429s keep the security headers');
  } finally { await s.close(); }
});

test('X-Forwarded-For counts toward the per-IP limit only with trustProxy', async () => {
  const hit = (base, xff) => fetch(`${base}/api/ping`, { headers: { 'x-forwarded-for': xff } });
  const register = (r) => r.get('/api/ping', () => ({ ok: true }), { public: true });

  const direct = await serve({ rateLimit: { ipPerMin: 2, writesPerMin: 240 } }, register);
  try {
    assert.equal((await hit(direct.base, '1.1.1.1')).status, 200);
    assert.equal((await hit(direct.base, '2.2.2.2')).status, 200);
    assert.equal((await hit(direct.base, '3.3.3.3')).status, 429, 'rotating the header does not reset the limit');
  } finally { await direct.close(); }

  const proxied = await serve({ trustProxy: true, rateLimit: { ipPerMin: 2, writesPerMin: 240 } }, register);
  try {
    for (const xff of ['1.1.1.1', '2.2.2.2', '3.3.3.3']) assert.equal((await hit(proxied.base, xff)).status, 200, xff);
    assert.equal((await hit(proxied.base, '3.3.3.3')).status, 200, 'second request from the same forwarded client');
    assert.equal((await hit(proxied.base, '3.3.3.3')).status, 429, 'the same forwarded client is limited');
  } finally { await proxied.close(); }
});

test('signed-in requests are limited per user, not per IP: 60 users from one address, 20 requests each, all pass', async () => {
  const s = await serve({ rateLimit: { ipPerMin: 100, userPerMin: 100, writesPerMin: 240 } }, (r) => r.get('/api/me', () => ({ ok: true }), { public: true }));
  try {
    const results = await Promise.all(Array.from({ length: 60 }, async (_, u) => {
      const codes = [];
      for (let i = 0; i < 20; i++) codes.push((await fetch(`${s.base}/api/me`, { headers: { 'x-user': `user-${u}` } })).status);
      return codes;
    }));
    assert.ok(results.flat().every((c) => c === 200), 'every request from every signed-in user passes');
  } finally { await s.close(); }
});

test('anonymous requests from one IP share the per-IP budget, and a signed-in user has its own budget', async () => {
  const s = await serve({ rateLimit: { ipPerMin: 2, userPerMin: 2, writesPerMin: 240 } }, (r) => r.get('/api/me', () => ({ ok: true }), { public: true }));
  try {
    const get = (user) => fetch(`${s.base}/api/me`, user ? { headers: { 'x-user': user } } : {});
    assert.equal((await get()).status, 200);
    assert.equal((await get()).status, 200);
    assert.equal((await get()).status, 429, 'third anonymous request from this IP is refused');
    assert.equal((await get('ann')).status, 200, 'a signed-in user is not counted against the anonymous IP budget');
    assert.equal((await get('ann')).status, 200);
    const blocked = await get('ann');
    assert.equal(blocked.status, 429, 'the user limit applies to that user');
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    assert.equal((await get('ben')).status, 200, 'another user is unaffected');
  } finally { await s.close(); }
});

test('mutating requests are limited per signed-in user; reads and other users are not', async () => {
  const s = await serve({ rateLimit: { ipPerMin: 600, writesPerMin: 2 } }, (r) => {
    r.get('/api/things', () => ({ ok: true }));
    r.post('/api/things', () => ({ ok: true }));
  });
  try {
    const call = (method, user) => fetch(`${s.base}/api/things`, { method, headers: { 'x-user': user, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
    assert.equal((await call('POST', 'ann')).status, 200);
    assert.equal((await call('POST', 'ann')).status, 200);
    const blocked = await call('POST', 'ann');
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    assert.equal((await call('GET', 'ann')).status, 200, 'reads are not counted');
    assert.equal((await call('POST', 'ben')).status, 200, 'another user has their own budget');
  } finally { await s.close(); }
});

test('a route option limit tightens one route: per user, or per IP for public routes', async () => {
  const s = await serve({}, (r) => {
    r.post('/api/tight', () => ({ ok: true }), { limit: { windowMs: 60_000, max: 2, key: 'user' } });
    r.get('/api/loose', () => ({ ok: true }), { public: true, limit: { windowMs: 60_000, max: 1, key: 'ip' } });
  });
  try {
    const tight = (user) => fetch(`${s.base}/api/tight`, { method: 'POST', headers: { 'x-user': user, 'content-type': 'application/json' }, body: '{}' });
    assert.equal((await tight('ann')).status, 200);
    assert.equal((await tight('ann')).status, 200);
    const blocked = await tight('ann');
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 50, 'a 60 second window');
    assert.equal((await tight('ben')).status, 200);
    assert.equal((await fetch(`${s.base}/api/loose`)).status, 200);
    assert.equal((await fetch(`${s.base}/api/loose`)).status, 429);
  } finally { await s.close(); }
});

test('clientIp is what the per-IP route limit counts, so trustProxy applies there too', async () => {
  const register = (r) => r.get('/api/loose', () => ({ ok: true }), { public: true, limit: { windowMs: 60_000, max: 1, key: 'ip' } });
  const s = await serve({ trustProxy: true }, register);
  try {
    assert.equal((await fetch(`${s.base}/api/loose`, { headers: { 'x-forwarded-for': '1.1.1.1' } })).status, 200);
    assert.equal((await fetch(`${s.base}/api/loose`, { headers: { 'x-forwarded-for': '2.2.2.2' } })).status, 200);
  } finally { await s.close(); }
});

test('config: member cap, trustProxy and rate limits read from env with safe defaults and clear errors', () => {
  const keys = ['KILN_MAX_MEMBERS', 'KILN_TRUST_PROXY', 'KILN_RATE_IP_PER_MIN', 'KILN_RATE_USER_PER_MIN', 'KILN_RATE_WRITES_PER_MIN'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const load = () => loadConfig({ dataDir: mkdtempSync(join(tmpdir(), 'kiln-cfg-')) });
  try {
    for (const k of keys) delete process.env[k];
    let c = load();
    assert.equal(c.maxMembers, 50);
    assert.equal(c.trustProxy, false);
    assert.deepEqual(c.rateLimit, { ipPerMin: 600, userPerMin: 600, writesPerMin: 240 });

    process.env.KILN_MAX_MEMBERS = '51';
    process.env.KILN_TRUST_PROXY = '1';
    process.env.KILN_RATE_IP_PER_MIN = '900';
    process.env.KILN_RATE_USER_PER_MIN = '700';
    c = load();
    assert.equal(c.maxMembers, 51);
    assert.equal(c.trustProxy, true);
    assert.equal(c.rateLimit.ipPerMin, 900);
    assert.equal(c.rateLimit.userPerMin, 700);

    process.env.KILN_TRUST_PROXY = '0';
    assert.equal(load().trustProxy, false);

    for (const bad of ['1', '501', '2.5', 'fifty', '-3']) {
      process.env.KILN_MAX_MEMBERS = bad;
      assert.throws(() => load(), /KILN_MAX_MEMBERS must be a whole number from 2 to 500/, bad);
    }
    process.env.KILN_MAX_MEMBERS = '500';
    assert.equal(load().maxMembers, 500);
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

test('config: KILN_AI_KEYS is on by default, off turns provider keys off, any other value stops the boot', () => {
  const saved = process.env.KILN_AI_KEYS;
  const load = () => loadConfig({ dataDir: mkdtempSync(join(tmpdir(), 'kiln-cfg-')) });
  try {
    delete process.env.KILN_AI_KEYS;
    assert.equal(load().aiKeys, true);
    process.env.KILN_AI_KEYS = 'on';
    assert.equal(load().aiKeys, true);
    process.env.KILN_AI_KEYS = 'off';
    assert.equal(load().aiKeys, false);
    for (const bad of ['OFF', 'no', '0']) {
      process.env.KILN_AI_KEYS = bad;
      assert.throws(() => load(), /KILN_AI_KEYS must be on or off/, bad);
    }
  } finally {
    if (saved === undefined) delete process.env.KILN_AI_KEYS; else process.env.KILN_AI_KEYS = saved;
  }
});
