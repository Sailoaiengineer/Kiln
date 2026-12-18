import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseSse, streamChat } from './stream.js';
import { ApiError } from '../api.js';

const enc = new TextEncoder();
const realFetch = globalThis.fetch;
const realStorage = globalThis.localStorage;
afterEach(() => { globalThis.fetch = realFetch; globalThis.localStorage = realStorage; delete globalThis.dispatchEvent; });

// Deterministic PRNG, so a failing split pattern reproduces.
function rng(seed) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; }
// Cuts bytes into 1-7 byte pieces: splits land mid-line, mid-field and mid-UTF-8 character.
function splitRandom(bytes, seed) {
  const rand = rng(seed); const parts = []; let i = 0;
  while (i < bytes.length) { const n = 1 + Math.floor(rand() * 7); parts.push(bytes.subarray(i, i + n)); i += n; }
  return parts;
}

// A response whose body delivers the given byte pieces; if hold is set, it stays open after them until aborted.
function sseResponse(text, { seed = 1, hold = false, signal } = {}) {
  const parts = splitRandom(enc.encode(text), seed);
  let i = 0;
  const body = new ReadableStream({
    start(c) { signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')), { once: true }); },
    pull(c) {
      if (i < parts.length) return c.enqueue(parts[i++]);
      if (hold) return new Promise(() => {});
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

// Installs a fetch stand-in that records each call and answers with reply(call).
function stubFetch(reply) {
  const calls = [];
  globalThis.fetch = async (url, init) => { const call = { url, init, body: JSON.parse(init.body) }; calls.push(call); return reply(call); };
  return calls;
}

const sse = (...objs) => objs.map((o) => `data: ${JSON.stringify(o)}\n\n`).join('');

test('parseSse: any split point, CRLF, comments, multi-line data, CR at a chunk edge', () => {
  const text = 'data: {"x":1}\r\n\r\n: keep-alive\n\nevent: foo\ndata: a\ndata: b\n\nid: 9\r\ndata: c\r\r';
  const expected = [{ event: 'message', data: '{"x":1}' }, { event: 'foo', data: 'a\nb' }, { event: 'message', data: 'c' }];
  for (let seed = 1; seed <= 30; seed++) {
    const p = parseSse(); const got = []; const dec = new TextDecoder();
    for (const piece of splitRandom(enc.encode(text), seed)) got.push(...p.push(dec.decode(piece, { stream: true })));
    got.push(...p.push('', true));
    assert.deepEqual(got, expected, `seed ${seed}`);
  }
  const edge = parseSse();
  assert.deepEqual(edge.push('data: a\r'), []);
  assert.deepEqual(edge.push('\n\r'), []);
  assert.deepEqual(edge.push('\n'), [{ event: 'message', data: 'a' }], 'CR LF split across chunks is one line break');
});

test('streamChat: sends stream and the token, deltas arrive in order, done carries usage and cost', async () => {
  globalThis.localStorage = { getItem: (k) => (k === 'kiln.token' ? 'tok-123' : null), setItem() {}, removeItem() {} };
  const parts = ['Hel', 'lo wörld ✓ ', '🎉!'];
  const text = sse(...parts.map((t) => ({ type: 'delta', text: t })), { type: 'done', usage: { inputTokens: 12, outputTokens: 7 }, costUsd: 0.000188, remainingUsd: 0.49 });
  for (let seed = 1; seed <= 25; seed++) {
    const calls = stubFetch(() => sseResponse(text, { seed }));
    const got = [];
    const res = await streamChat({ sourceId: 'k1', model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }] }, { onDelta: (t) => got.push(t) });
    assert.deepEqual(got, parts, `seed ${seed}`);
    assert.deepEqual(res, { usage: { inputTokens: 12, outputTokens: 7 }, costUsd: 0.000188, remainingUsd: 0.49 });
    assert.equal(calls[0].url, '/api/ai/chat');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers.authorization, 'Bearer tok-123');
    assert.equal(calls[0].body.stream, true);
    assert.equal(calls[0].body.sourceId, 'k1');
  }
});

test('streamChat: an error event rejects with its status and message, after the deltas before it', async () => {
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  stubFetch(() => sseResponse(sse({ type: 'delta', text: 'partial' }, { type: 'error', status: 502, message: 'Anthropic stopped the response before it finished. Try again.' })));
  const got = [];
  await assert.rejects(streamChat({}, { onDelta: (t) => got.push(t) }), (e) => {
    assert.equal(e.status, 502);
    assert.equal(e.message, 'Anthropic stopped the response before it finished. Try again.');
    return true;
  });
  assert.deepEqual(got, ['partial']);
});

test('streamChat: a JSON error before the stream rejects with the status and the server message', async () => {
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  stubFetch(() => new Response(JSON.stringify({ error: 'Monthly cap reached: $0.5000 of $0.50 used this month.' }), { status: 402, headers: { 'content-type': 'application/json' } }));
  await assert.rejects(streamChat({}, { onDelta() { assert.fail('no deltas expected'); } }), (e) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 402);
    assert.equal(e.message, 'Monthly cap reached: $0.5000 of $0.50 used this month.');
    return true;
  });
});

test('streamChat: a 401 clears the session token and tells the app it is signed out', async () => {
  let token = 'old';
  globalThis.localStorage = { getItem: () => token, setItem() {}, removeItem() { token = null; } };
  const events = [];
  globalThis.dispatchEvent = (e) => events.push(e.type);
  stubFetch(() => new Response('{"error":"Sign in required"}', { status: 401, headers: { 'content-type': 'application/json' } }));
  await assert.rejects(streamChat({}), { status: 401, message: 'Sign in required' });
  assert.equal(token, null);
  assert.deepEqual(events, ['kiln:signed-out']);
});

test('streamChat: aborting mid-stream rejects with an AbortError', async () => {
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const ac = new AbortController();
  const got = [];
  stubFetch(({ init }) => sseResponse(sse({ type: 'delta', text: 'one' }), { hold: true, signal: init.signal }));
  const p = streamChat({}, { signal: ac.signal, onDelta: (t) => { got.push(t); ac.abort(); } });
  await assert.rejects(p, { name: 'AbortError' });
  assert.deepEqual(got, ['one']);
});

test('streamChat: a stream that ends without done is an error, not an empty success', async () => {
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  stubFetch(() => sseResponse(sse({ type: 'delta', text: 'cut' })));
  await assert.rejects(streamChat({}), (e) => e.status === 502 && /ended before it finished/.test(e.message));
});
