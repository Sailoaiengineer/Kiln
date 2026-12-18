import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';
import { createHub, sendBounded, WS_LIMITS } from './ws.js';

// A bare hub on its own HTTP server: /?u=<userId> authenticates as that user.
async function serve(opts = {}) {
  const hub = createHub({ log: () => {}, ...opts });
  hub.on('echo.', () => ({}));
  const server = http.createServer((req, res) => res.end());
  server.on('upgrade', (req, socket, head) => {
    const id = new URL(req.url, 'http://x').searchParams.get('u');
    hub.wss.handleUpgrade(req, socket, head, (ws) => hub.attach(ws, { id }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    hub, port,
    connect: (user, wsOpts) => new WebSocket(`ws://127.0.0.1:${port}/?u=${user}`, wsOpts),
    close: () => { hub.close(); for (const c of hub.clients) c.ws.terminate(); server.close(); },
  };
}
const opened = (ws) => new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
const closed = (ws) => new Promise((r) => ws.once('close', (code, reason) => r({ code, reason: reason.toString() })));
const until = async (fn, ms = 3000) => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('heartbeat terminates a socket that stops answering pings, and keeps a healthy one', async () => {
  const s = await serve({ pingMs: 100 });
  try {
    const dead = s.connect('a', { autoPong: false });
    const alive = s.connect('b');
    await Promise.all([opened(dead), opened(alive)]);
    const deadClosed = closed(dead);
    assert.equal((await Promise.race([deadClosed, sleep(3000).then(() => 'open')])).code, 1006);
    assert.equal(alive.readyState, WebSocket.OPEN);
    assert.equal([...s.hub.clients].filter((c) => c.user.id === 'b').length, 1);
    alive.close();
  } finally { s.close(); }
});

test('a slow client whose queue passes maxBuffered is terminated, and fast clients keep receiving', async () => {
  const s = await serve({ maxBuffered: 4 * 1024 * 1024 });
  try {
    const slow = s.connect('slow');
    const fast = s.connect('fast');
    await Promise.all([opened(slow), opened(fast)]);
    await until(() => s.hub.clients.size === 2);
    for (const c of s.hub.clients) s.hub.subscribe(c, 'project:p1');
    let fastGot = 0;
    fast.on('message', () => { fastGot++; });
    slow._socket.pause(); // stop reading: the kernel buffers fill, then the server's queue grows
    const big = 'x'.repeat(256 * 1024);
    for (let i = 0; i < 400 && s.hub.clients.size === 2; i++) {
      s.hub.publish('project:p1', { t: 'big', i, big });
      await sleep(5);
    }
    await until(() => s.hub.clients.size === 1, 5000);
    assert.equal([...s.hub.clients][0].user.id, 'fast');
    slow._socket.resume();
    await until(() => fastGot > 0);
    fast.close();
  } finally { s.close(); }
});

test('sendBounded refuses to queue to a socket that is not open', () => {
  assert.equal(sendBounded({ readyState: 3, send() { throw new Error('should not send'); } }, 'x'), false);
});

test('inbound messages over the rate limit close the socket with 1008', async () => {
  const s = await serve({ rate: { windowMs: 10_000, max: 5 } });
  try {
    const ws = s.connect('a');
    await opened(ws);
    const c = closed(ws);
    for (let i = 0; i < 6; i++) ws.send(JSON.stringify({ t: 'echo.x', id: String(i) }));
    const { code, reason } = await c;
    assert.equal(code, 1008);
    assert.equal(reason, 'Rate limit exceeded');
    await until(() => s.hub.clients.size === 0);
  } finally { s.close(); }
});

test('the default inbound rate is 200 messages per 10 s', async () => {
  assert.deepEqual(WS_LIMITS.rate, { windowMs: 10_000, max: 200 });
  const s = await serve();
  try {
    const ws = s.connect('a');
    await opened(ws);
    let answered = 0;
    ws.on('message', () => { answered++; });
    for (let i = 0; i < 200; i++) ws.send(JSON.stringify({ t: 'echo.x', id: String(i) }));
    await until(() => answered === 200);
    assert.equal(ws.readyState, WebSocket.OPEN);
    ws.close();
  } finally { s.close(); }
});

test('a user may hold 20 /ws sockets; the 21st closes with 1008 and frees up when one closes', async () => {
  const s = await serve();
  try {
    const sockets = [];
    for (let i = 0; i < 20; i++) { const ws = s.connect('busy'); await opened(ws); sockets.push(ws); }
    const extra = s.connect('busy');
    const { code, reason } = await new Promise((r) => { extra.once('close', (c, rs) => r({ code: c, reason: rs.toString() })); extra.once('error', () => {}); });
    assert.equal(code, 1008);
    assert.equal(reason, 'Too many connections');
    assert.equal([...s.hub.clients].filter((c) => c.user.id === 'busy').length, 20);
    // another user is not affected by busy's cap
    const other = s.connect('other'); await opened(other); other.close();

    const oldest = sockets.pop();
    const c = closed(oldest);
    oldest.close();
    await c;
    await until(() => s.hub.clients.size === 19);
    const again = s.connect('busy');
    await opened(again);
    again.close();
    for (const ws of sockets) ws.close();
  } finally { s.close(); }
});

test('a message over maxPayload (1 MB) closes the socket with 1009', async () => {
  const s = await serve();
  try {
    const ws = s.connect('a');
    await opened(ws);
    const c = closed(ws);
    ws.send(Buffer.alloc(1024 * 1024 + 1, 0x61));
    assert.equal((await c).code, 1009);
  } finally { s.close(); }
});

test('publish serializes the message once and every subscriber gets the same bytes', () => {
  const hub = createHub({ log: () => {} });
  const got = [];
  for (let i = 0; i < 10; i++) {
    const c = { id: i, topics: new Set(), sendRaw: (d) => got.push([i, d]) };
    hub.subscribe(c, 'project:p');
  }
  const realStringify = JSON.stringify;
  let calls = 0;
  JSON.stringify = (...a) => { calls++; return realStringify(...a); };
  try { hub.publish('project:p', { t: 'x', n: 1 }); } finally { JSON.stringify = realStringify; }
  assert.equal(calls, 1);
  assert.equal(got.length, 10);
  assert.ok(got.every(([, d]) => d === got[0][1]));
  hub.close();
});
