import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';
import { streamComplete, sseParser } from './providers.js';

const ANT = 'sk-ant-api03-Ab3dEf7hIj1kLm9nOp2q'; // format-valid fake keys
const OAI = 'sk-proj-Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk';
const PARTS = ['Hel', 'lo wörld ✓ ', '🎉!']; // multi-byte characters, so byte splits land inside them
const enc = new TextEncoder();

// Deterministic PRNG so a failing split pattern reproduces.
function rng(seed) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; }
// Cuts bytes into 1-7 byte pieces: splits land mid-line, mid-field and mid-UTF-8 character.
function splitRandom(bytes, seed) {
  const rand = rng(seed); const parts = []; let i = 0;
  while (i < bytes.length) { const n = 1 + Math.floor(rand() * 7); parts.push(bytes.subarray(i, i + n)); i += n; }
  return parts;
}

// Anthropic Messages stream: message_start carries input tokens, message_delta the output count, then message_stop.
const ev = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const antHead = (input) => ev('message_start', { type: 'message_start', message: { usage: { input_tokens: input, output_tokens: 1 } } });
const antDeltas = (parts) => parts.map((text) => ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })).join('');
const antEnd = (output) => ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: output } })
  + ev('message_stop', { type: 'message_stop' });
const ant = (parts, input, output) => antHead(input) + antDeltas(parts) + antEnd(output);

// OpenAI Chat Completions stream: deltas, a usage-only chunk with empty choices, then [DONE].
const data = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const oai = (parts, input, output) => data({ choices: [{ index: 0, delta: { role: 'assistant' } }] })
  + parts.map((content) => data({ choices: [{ index: 0, delta: { content } }] })).join('')
  + data({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  + data({ choices: [], usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output } })
  + 'data: [DONE]\n\n';

// Stands in for fetch to a provider. reply(call) → { status, body } for a plain answer, { sse } for a stream,
// { sse, hold: true } to keep the stream open after the SSE text, or { hang: true } to never answer.
// Like fetch, an aborted signal errors the response body (or the pending request).
function fakeProvider(reply, { seed = 1 } = {}) {
  const calls = [];
  const f = async (url, init) => {
    const call = { url, headers: init.headers, body: JSON.parse(init.body), signal: init.signal };
    calls.push(call);
    const r = reply(call);
    if (r.hang) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
    if (r.status) return new Response(JSON.stringify(r.body ?? {}), { status: r.status, headers: { 'content-type': 'application/json' } });
    const parts = splitRandom(enc.encode(r.sse), seed);
    let i = 0;
    const stream = new ReadableStream({
      start(c) { init.signal.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')), { once: true }); },
      pull(c) {
        if (i < parts.length) return c.enqueue(parts[i++]);
        if (r.hold) return new Promise(() => {}); // open but silent, until aborted
        c.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  return { f, calls };
}

// Polls until fn returns a truthy value.
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

// Parses a complete SSE response body into its JSON events.
const events = (text) => text.split('\n\n').filter(Boolean).map((block) => JSON.parse(block.split('\n').find((l) => l.startsWith('data: ')).slice(6)));

async function setup(overrides = {}) {
  const t = await boot(overrides);
  const db = t.ctx.db;
  const owner = makeUser(db, 'Alex');
  const grantee = makeUser(db, 'Jamie');
  addMember(db, makeProject(db, owner.user.id), grantee.user.id, 'Editor');
  const addKey = async (provider = 'anthropic', key = ANT) => (await t.api('POST', '/api/ai/keys', { provider, label: 'Team key', key }, owner.token)).data;
  const grant = async (keyId, cap) => {
    const g = (await t.api('POST', '/api/ai/grants', { keyId, userId: grantee.user.id, monthlyCapUsd: cap }, owner.token)).data;
    await t.api('POST', `/api/ai/grants/${g.id}/accept`, undefined, grantee.token);
  };
  // Raw streaming request over real HTTP; returns the Response so tests can read it incrementally.
  const stream = (token, body, signal) => fetch(`${t.base}/api/ai/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ stream: true, ...body }), signal,
  });
  const rows = () => db.prepare('SELECT * FROM ai_usage ORDER BY at, id').all();
  // A reservation left behind would still hold zero tokens.
  const assertNoReservation = () => assert.equal(rows().filter((r) => r.input_tokens === 0 && r.output_tokens === 0).length, 0, 'no reservation left dangling');
  return { t, db, owner, grantee, addKey, grant, stream, rows, assertNoReservation, close: t.close };
}

const chatBody = (sourceId, extra = {}) => ({ sourceId, model: 'claude-opus-5-5', system: 'be brief', messages: [{ role: 'user', content: 'hi' }], maxTokens: 100, ...extra });

test('sseParser: any split point, CRLF, comments, multi-line data and CR at a chunk edge', () => {
  const text = 'data: {"x":1}\r\n\r\n: keep-alive\n\nevent: foo\ndata: a\ndata: b\n\nid: 9\r\ndata: c\r\r';
  const expected = [{ event: 'message', data: '{"x":1}' }, { event: 'foo', data: 'a\nb' }, { event: 'message', data: 'c' }];
  for (let seed = 1; seed <= 30; seed++) {
    const p = sseParser(); const got = []; const dec = new TextDecoder();
    for (const piece of splitRandom(enc.encode(text), seed)) got.push(...p.push(dec.decode(piece, { stream: true })));
    got.push(...p.push('', true));
    assert.deepEqual(got, expected, `seed ${seed}`);
  }
  const edge = sseParser();
  assert.deepEqual(edge.push('data: a\r'), [], 'a trailing CR waits for the next chunk');
  assert.deepEqual(edge.push('\n\r'), []);
  assert.deepEqual(edge.push('\n'), [{ event: 'message', data: 'a' }], 'CR LF split across chunks is one line break, not two');
});

test('streamComplete: both provider formats, deltas in order, usage read, at every random byte split', async () => {
  const messages = [{ role: 'user', content: 'hi' }];
  for (let seed = 1; seed <= 40; seed++) {
    const deltas = [];
    const a = fakeProvider(() => ({ sse: ': ping\n\n' + ant(PARTS, 12, 7).replace(/\n/g, '\r\n') }), { seed });
    const out = await streamComplete({ provider: 'anthropic', key: ANT, model: 'claude-opus-5-5', system: 'sys', messages, maxTokens: 50, fetch: a.f, onDelta: (t) => deltas.push(t) });
    assert.deepEqual(deltas, PARTS, `anthropic seed ${seed}`);
    assert.deepEqual(out, { text: PARTS.join(''), inputTokens: 12, outputTokens: 7 });
    assert.equal(a.calls[0].url, 'https://api.anthropic.com/v1/messages');
    assert.equal(a.calls[0].body.stream, true);
    assert.equal(a.calls[0].body.system, 'sys');

    const o = fakeProvider(() => ({ sse: oai(PARTS, 12, 7) }), { seed });
    const seen = [];
    const out2 = await streamComplete({ provider: 'openai', key: OAI, model: 'gpt-6-luna', system: 'sys', messages, maxTokens: 50, fetch: o.f, onDelta: (t) => seen.push(t) });
    assert.deepEqual(seen, PARTS, `openai seed ${seed}`);
    assert.deepEqual(out2, { text: PARTS.join(''), inputTokens: 12, outputTokens: 7 });
    assert.equal(o.calls[0].body.stream, true);
    assert.deepEqual(o.calls[0].body.stream_options, { include_usage: true });
    assert.equal(o.calls[0].body.messages[0].role, 'system');
  }
});

test('streamComplete: a stream that ends without its terminal event fails and reports what arrived', async () => {
  const p = fakeProvider(() => ({ sse: antHead(5) + antDeltas(['abc']) }));
  await assert.rejects(streamComplete({ provider: 'anthropic', key: ANT, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'x' }], maxTokens: 9, fetch: p.f, onDelta() {} }), (e) => {
    assert.equal(e.status, 502);
    assert.deepEqual(e.partial, { text: 'abc', inputTokens: 5, outputTokens: undefined });
    return true;
  });
});

test('streamComplete: a provider that goes silent past the idle limit fails with what arrived, not an abort', async () => {
  const p = fakeProvider(() => ({ sse: antHead(4) + antDeltas(['hi']), hold: true }));
  await assert.rejects(streamComplete({ provider: 'anthropic', key: ANT, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'x' }], maxTokens: 9, fetch: p.f, onDelta() {}, idleMs: 30 }), (e) => {
    assert.equal(e.status, 502);
    assert.equal(e.name, 'Error');
    assert.deepEqual(e.partial, { text: 'hi', inputTokens: 4, outputTokens: undefined });
    return true;
  });
  assert.ok(p.calls[0].signal.aborted, 'upstream request is aborted');
});

test('stream: SSE headers, deltas in order, done with usage and cost, actual usage billed', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    const mock = fakeProvider(() => ({ sse: ant(PARTS, 12, 7) }));
    s.t.ctx.fetch = mock.f;
    const r = await s.stream(s.owner.token, chatBody(key.id));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'text/event-stream');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(r.headers.get('x-accel-buffering'), 'no');
    const evs = events(await r.text());
    assert.deepEqual(evs.slice(0, -1), PARTS.map((text) => ({ type: 'delta', text })));
    assert.deepEqual(evs.at(-1), {
      type: 'done', usage: { inputTokens: 12, outputTokens: 7 }, costUsd: 0.000188, remainingUsd: null, // 12 x $4 + 7 x $20 per million
    });
    assert.equal(mock.calls[0].body.stream, true);
    const row = s.rows();
    assert.equal(row.length, 1);
    assert.deepEqual([row[0].input_tokens, row[0].output_tokens, row[0].cost_microusd], [12, 7, 188]);
    s.assertNoReservation();
  } finally { await s.close(); }
});

test('stream: cap is enforced before any byte is streamed; the provider is not called', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    const mock = fakeProvider(() => ({ sse: ant(PARTS, 1, 1) }));
    s.t.ctx.fetch = mock.f;
    await s.grant(key.id, 0.5);
    const huge = await s.stream(s.grantee.token, chatBody(key.id, { messages: [{ role: 'user', content: 'x'.repeat(390000) }], maxTokens: 4096 }));
    assert.equal(huge.status, 402);
    assert.match(huge.headers.get('content-type'), /application\/json/);
    assert.match((await huge.json()).error, /Monthly cap reached/);
    assert.equal(mock.calls.length, 0);
    assert.equal(s.rows().length, 0);

    const ok = await s.stream(s.grantee.token, chatBody(key.id));
    assert.equal(ok.status, 200);
    assert.equal(events(await ok.text()).at(-1).remainingUsd, 0.499976); // 0.5 minus 1 x $4 + 1 x $20 per million
  } finally { await s.close(); }
});

test('stream: validation errors stay plain JSON 400s before any stream starts', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    const mock = fakeProvider(() => ({ sse: ant(PARTS, 1, 1) }));
    s.t.ctx.fetch = mock.f;
    const r = await s.stream(s.owner.token, chatBody(key.id, { model: 'gpt-9' }));
    assert.equal(r.status, 400);
    assert.match(r.headers.get('content-type'), /application\/json/);
    assert.equal((await r.json()).error, 'Unknown model');
    assert.equal(mock.calls.length, 0);
  } finally { await s.close(); }
});

test('stream: upstream failure before the stream is a JSON 502 and nothing is billed', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    s.t.ctx.fetch = fakeProvider(() => ({ status: 500, body: { error: 'boom' } })).f;
    const r = await s.stream(s.owner.token, chatBody(key.id));
    assert.equal(r.status, 502);
    assert.match(r.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await r.json(), { error: 'Anthropic returned HTTP 500' });
    assert.equal(s.rows().length, 0, 'reservation removed');
  } finally { await s.close(); }
});

test('stream: upstream error event mid-stream sends an error event and bills what was consumed', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    const sse = antHead(20) + antDeltas(['Hello', ' wor'])
      + ev('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
    s.t.ctx.fetch = fakeProvider(() => ({ sse })).f;
    const r = await s.stream(s.owner.token, chatBody(key.id));
    assert.equal(r.status, 200, 'headers were already sent');
    const evs = events(await r.text());
    assert.deepEqual(evs, [
      { type: 'delta', text: 'Hello' },
      { type: 'delta', text: ' wor' },
      { type: 'error', status: 502, message: 'Anthropic stopped the response before it finished. Try again.' },
    ]);
    const [row] = s.rows();
    // input 20 from message_start; output: 9 characters of text at 3.5 characters a token = 3 tokens
    assert.deepEqual([row.input_tokens, row.output_tokens, row.cost_microusd], [20, 3, 140]);
    s.assertNoReservation();
  } finally { await s.close(); }
});

test('stream: client abort mid-stream aborts upstream and bills the partial usage', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    const mock = fakeProvider(() => ({ sse: antHead(30) + antDeltas(['Hello there, ']), hold: true }));
    s.t.ctx.fetch = mock.f;
    const ac = new AbortController();
    const r = await s.stream(s.owner.token, chatBody(key.id), ac.signal);
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let got = '';
    while (!got.includes('Hello there, ')) got += dec.decode((await reader.read()).value, { stream: true });
    ac.abort();
    await assert.rejects(reader.read(), { name: 'AbortError' });

    await until(() => mock.calls[0].signal.aborted);
    await until(() => s.rows()[0]?.input_tokens === 30);
    const [row] = s.rows();
    // input 30 from message_start; output: 13 characters = 4 tokens
    assert.deepEqual([row.input_tokens, row.output_tokens, row.cost_microusd], [30, 4, 200]);
    s.assertNoReservation();
  } finally { await s.close(); }
});

test('stream: client abort before the provider answers aborts upstream and leaves no charge', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    const mock = fakeProvider(() => ({ hang: true }));
    s.t.ctx.fetch = mock.f;
    const ac = new AbortController();
    const pending = s.stream(s.owner.token, chatBody(key.id), ac.signal);
    await until(() => mock.calls.length === 1);
    ac.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await until(() => mock.calls[0].signal.aborted);
    await until(() => s.rows().length === 0);
    assert.equal(s.rows().length, 0, 'reservation removed, nothing billed');
  } finally { await s.close(); }
});

test('stream: OpenAI format over the route, usage from the final chunk', async () => {
  const s = await setup();
  try {
    const key = await s.addKey('openai', OAI);
    s.t.ctx.fetch = fakeProvider(() => ({ sse: oai(PARTS, 500, 100) })).f;
    const r = await s.stream(s.owner.token, chatBody(key.id, { model: 'gpt-6-luna' }));
    const done = events(await r.text()).at(-1);
    assert.equal(done.type, 'done');
    assert.equal(done.costUsd, 0.0001); // 500 x $0.10 + 100 x $0.50 per million
    s.assertNoReservation();
  } finally { await s.close(); }
});

// Gemini streamGenerateContent (alt=sse): a thought part that must not be shown, text parts, and the final chunk with
// finishReason and the usage counts, which replace the earlier ones. Billed output = 7 candidates + 5 thoughts.
const GEM = 'AIzaSyFakeFakeFakeFakeFakeFakeFakeFake';
const MIS = 'Ab3dEf7hIj1kLm9nOp2qRs4t';
const gemChunk = (text, extra = {}) => ({ candidates: [{ content: { role: 'model', parts: [{ text }] }, index: 0, ...extra }] });
const gemSse = () => [
  { candidates: [{ content: { role: 'model', parts: [{ text: 'pondering', thought: true }] } }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1 } },
  gemChunk(PARTS[0]),
  gemChunk(PARTS[1]),
  { ...gemChunk(PARTS[2], { finishReason: 'STOP' }), usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 7, thoughtsTokenCount: 5, totalTokenCount: 24 } },
].map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join('');

// Ollama /api/chat: NDJSON, one object per line; the done line carries the counts.
const ollamaLines = (parts, input, output) => parts.map((content) => `${JSON.stringify({ model: 'llama3.2', message: { role: 'assistant', content }, done: false })}\n`).join('')
  + `${JSON.stringify({ model: 'llama3.2', message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: input, eval_count: output })}\n`;

const msgs = [{ role: 'user', content: 'hi' }];

test('streamComplete: Gemini SSE at every byte split: thought parts skipped, usage includes thinking tokens, finishReason ends it', async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const deltas = [];
    const g = fakeProvider(() => ({ sse: gemSse() }), { seed });
    const out = await streamComplete({ provider: 'google', key: GEM, model: 'gemini-3.5-flash', system: 'sys', messages: msgs, maxTokens: 50, fetch: g.f, onDelta: (t) => deltas.push(t) });
    assert.deepEqual(deltas, PARTS, `seed ${seed}`);
    assert.deepEqual(out, { text: PARTS.join(''), inputTokens: 12, outputTokens: 12 }, `seed ${seed}: 7 candidates + 5 thoughts`);
  }
  const g = fakeProvider(() => ({ sse: gemSse() }));
  await streamComplete({ provider: 'google', key: GEM, model: 'gemini-3.5-flash', system: 'sys', messages: msgs, maxTokens: 50, fetch: g.f, onDelta() {} });
  assert.equal(g.calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:streamGenerateContent?alt=sse');
  assert.equal(g.calls[0].headers['x-goog-api-key'], GEM);
  assert.equal(g.calls[0].headers.authorization, undefined, 'Gemini takes the key in its own header');
  assert.deepEqual(g.calls[0].body.systemInstruction, { parts: [{ text: 'sys' }] });
  assert.equal(g.calls[0].body.generationConfig.maxOutputTokens, 50);
});

test('streamComplete: a Gemini stream that closes before finishReason fails with what arrived', async () => {
  const p = fakeProvider(() => ({ sse: `data: ${JSON.stringify(gemChunk('abc'))}\r\n\r\n` }));
  await assert.rejects(streamComplete({ provider: 'google', key: GEM, model: 'gemini-3.5-flash', messages: msgs, maxTokens: 9, fetch: p.f, onDelta() {} }), (e) => {
    assert.equal(e.status, 502);
    assert.equal(e.message, 'Google Gemini stopped the response before it finished. Try again.');
    assert.equal(e.partial.text, 'abc');
    return true;
  });
});

test('streamComplete: Gemini and Ollama error events fail as 502 with the partial text, never as a crash', async () => {
  const g = fakeProvider(() => ({ sse: `data: ${JSON.stringify(gemChunk('Hello'))}\n\ndata: ${JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE' } })}\n\n` }));
  await assert.rejects(streamComplete({ provider: 'google', key: GEM, model: 'gemini-3.5-flash', messages: msgs, maxTokens: 9, fetch: g.f, onDelta() {} }), (e) => {
    assert.equal(e.status, 502);
    assert.equal(e.partial.text, 'Hello');
    return true;
  });
  const o = fakeProvider(() => ({ sse: `${JSON.stringify({ message: { content: 'Hi' }, done: false })}\n{"error":"model requires more memory"}\n` }));
  await assert.rejects(streamComplete({ provider: 'ollama', key: '', model: 'llama3.2', messages: msgs, maxTokens: 9, baseUrl: 'http://ollama.test:11434', fetch: o.f, onDelta() {} }), (e) => {
    assert.equal(e.status, 502);
    assert.equal(e.partial.text, 'Hi');
    return true;
  });
});

test('streamComplete: Mistral keeps max_tokens, sends no stream_options, reads usage from the final chunk at every split', async () => {
  for (let seed = 1; seed <= 20; seed++) {
    const deltas = [];
    const m = fakeProvider(() => ({ sse: oai(PARTS, 500, 100) }), { seed });
    const out = await streamComplete({ provider: 'mistral', key: MIS, model: 'mistral-5-flash', system: 'sys', messages: msgs, maxTokens: 50, fetch: m.f, onDelta: (t) => deltas.push(t) });
    assert.deepEqual(deltas, PARTS, `seed ${seed}`);
    assert.deepEqual(out, { text: PARTS.join(''), inputTokens: 500, outputTokens: 100 });
  }
  const m = fakeProvider(() => ({ sse: oai(PARTS, 1, 1) }));
  await streamComplete({ provider: 'mistral', key: MIS, model: 'mistral-5-flash', system: 'sys', messages: msgs, maxTokens: 50, fetch: m.f, onDelta() {} });
  assert.equal(m.calls[0].url, 'https://api.mistral.ai/v1/chat/completions');
  assert.equal(m.calls[0].headers.authorization, `Bearer ${MIS}`);
  assert.equal(m.calls[0].body.max_tokens, 50);
  assert.equal(m.calls[0].body.max_completion_tokens, undefined);
  assert.equal(m.calls[0].body.stream_options, undefined);
  assert.equal(m.calls[0].body.messages[0].role, 'system');
});

test('streamComplete: Ollama NDJSON at every byte split, usage from the done line, no auth header, URL from baseUrl only', async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const deltas = [];
    const o = fakeProvider(() => ({ sse: ollamaLines(PARTS, 12, 7) }), { seed });
    const out = await streamComplete({ provider: 'ollama', key: '', model: 'llama3.2', system: 'sys', messages: msgs, maxTokens: 50, baseUrl: 'http://ollama.test:11434', fetch: o.f, onDelta: (t) => deltas.push(t) });
    assert.deepEqual(deltas, PARTS, `seed ${seed}`);
    assert.deepEqual(out, { text: PARTS.join(''), inputTokens: 12, outputTokens: 7 });
  }
  const o = fakeProvider(() => ({ sse: ollamaLines(PARTS, 1, 1) }));
  await streamComplete({ provider: 'ollama', key: '', model: 'llama3.2', system: 'sys', messages: msgs, maxTokens: 50, baseUrl: 'http://ollama.test:11434', fetch: o.f, onDelta() {} });
  assert.equal(o.calls[0].url, 'http://ollama.test:11434/api/chat');
  assert.deepEqual(o.calls[0].headers, { 'content-type': 'application/json' });
  assert.equal(o.calls[0].body.stream, true);
  assert.equal(o.calls[0].body.options.num_predict, 50);
  assert.equal(o.calls[0].body.messages[0].role, 'system');
});

test('stream route: Gemini SSE is relayed and billed from its usage, thinking tokens as output', async () => {
  const s = await setup();
  try {
    const key = await s.addKey('google', GEM);
    s.t.ctx.fetch = fakeProvider(() => ({ sse: gemSse() })).f;
    const r = await s.stream(s.owner.token, chatBody(key.id, { model: 'gemini-3.5-flash' }));
    const evs = events(await r.text());
    assert.deepEqual(evs.slice(0, -1), PARTS.map((text) => ({ type: 'delta', text })));
    assert.deepEqual(evs.at(-1), { type: 'done', usage: { inputTokens: 12, outputTokens: 12 }, costUsd: 0.000126, remainingUsd: null }); // 12 x $1.50 + 12 x $9 per million
    s.assertNoReservation();
  } finally { await s.close(); }
});

test('stream route: Ollama streams NDJSON relayed as deltas, costs nothing, and calls the configured URL', async () => {
  const s = await setup({ ollamaUrl: 'http://ollama.internal:11434', ollamaModels: 'llama3.2' });
  try {
    const created = await s.t.api('POST', '/api/ai/keys', { provider: 'ollama', label: 'GPU' }, s.owner.token);
    const mock = fakeProvider(() => ({ sse: ollamaLines(PARTS, 12, 7) }));
    s.t.ctx.fetch = mock.f;
    const r = await s.stream(s.owner.token, chatBody(created.data.id, { model: 'llama3.2' }));
    const evs = events(await r.text());
    assert.deepEqual(evs.slice(0, -1), PARTS.map((text) => ({ type: 'delta', text })));
    assert.deepEqual(evs.at(-1), { type: 'done', usage: { inputTokens: 12, outputTokens: 7 }, costUsd: 0, remainingUsd: null });
    assert.equal(mock.calls[0].url, 'http://ollama.internal:11434/api/chat');
    s.assertNoReservation();
  } finally { await s.close(); }
});
