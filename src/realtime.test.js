import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

// Fake browser globals: a socket that stays CONNECTING until the test opens it.
const sockets = [];
class FakeWS {
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
  send(d) { this.sent.push(JSON.parse(d)); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen(); }
}
globalThis.WebSocket = FakeWS;
globalThis.location = { protocol: 'http:', host: 'kiln.test' };
globalThis.localStorage = { getItem: () => 'tok', setItem() {}, removeItem() {} };
const rt = await import('./realtime.js');

test('a request that timed out while offline is not sent when the socket reconnects', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    rt.connect();
    const p = rt.request({ t: 'chat.send', body: 'hello team' });
    mock.timers.tick(15000);
    await assert.rejects(p, /Timed out/);
    sockets[0].open();
    assert.deepEqual(sockets[0].sent, []);
  } finally { mock.timers.reset(); }
});

test('a request made while connected is sent once and resolves on its reply', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const p = rt.request({ t: 'chat.send', body: 'second' });
    sockets[0].open();
    const sent = sockets[0].sent.filter((f) => f.body === 'second');
    assert.equal(sent.length, 1);
    sockets[0].onmessage({ data: JSON.stringify({ t: 'chat.send.ok', id: sent[0].id, message: null }) });
    await p;
  } finally { mock.timers.reset(); }
});

test('disconnect cancels a pending reconnect, so a signed-out page does not reconnect', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const n = sockets.length;
    const s = sockets.at(-1);
    s.readyState = 3; s.onclose(); // dropped by the server: a reconnect is scheduled
    rt.disconnect(); // sign out before it fires
    mock.timers.tick(20000);
    assert.equal(sockets.length, n);
  } finally { mock.timers.reset(); }
});

test("a replaced socket's late close does not fail the new socket's requests", async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    rt.connect();
    const old = sockets.at(-1);
    const oldClose = old.onclose;
    rt.disconnect();
    rt.connect(); // sign in again
    const fresh = sockets.at(-1);
    fresh.open();
    let closes = 0; const off = rt.on('rt.close', () => closes++);
    const p = rt.request({ t: 'chat.send', body: 'after' });
    oldClose?.(); // the browser delivers the old socket's close event late
    const f = fresh.sent.find((x) => x.body === 'after');
    fresh.onmessage({ data: JSON.stringify({ t: 'chat.send.ok', id: f.id }) });
    await p;
    assert.equal(closes, 0);
    off();
  } finally { mock.timers.reset(); }
});
