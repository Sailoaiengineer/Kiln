import { test } from 'node:test';
import assert from 'node:assert/strict';
import { complete, ollamaBase, ollamaModels, ndjsonParser, priceFor, PRICES } from './providers.js';

const enc = new TextEncoder();
const jsonFetch = (body, status = 200) => {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined }); return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); };
  return { f, calls };
};

test('ollamaBase: unset is null; only http(s) URLs are accepted, normalised without a trailing slash or credentials', () => {
  assert.equal(ollamaBase(undefined), null);
  assert.equal(ollamaBase(''), null);
  assert.equal(ollamaBase('http://gpu.lan:11434/'), 'http://gpu.lan:11434');
  assert.equal(ollamaBase('https://ai.example.com/ollama//'), 'https://ai.example.com/ollama');
  assert.equal(ollamaBase('http://user:pw@gpu.lan:11434/x?y=1#z'), 'http://gpu.lan:11434/x');
  for (const bad of ['gpu.lan:11434', 'file:///etc/passwd', 'ftp://x', 'javascript:alert(1)']) {
    assert.throws(() => ollamaBase(bad), /KILN_OLLAMA_URL must be an http/, bad);
  }
});

test('ollamaModels: disabled without a URL, never fetches', async () => {
  const { f, calls } = jsonFetch({ models: [{ name: 'x' }] });
  assert.deepEqual(await ollamaModels({ baseUrl: null, envModels: 'llama3.2', fetch: f })(), []);
  assert.deepEqual(await ollamaModels({ baseUrl: null, fetch: f })(), []);
  assert.equal(calls.length, 0);
});

test('ollamaModels: KILN_OLLAMA_MODELS wins and never fetches; blanks are dropped', async () => {
  const { f, calls } = jsonFetch({ models: [{ name: 'from-tags' }] });
  const list = ollamaModels({ baseUrl: 'http://o', envModels: ' llama3.2, ,qwen2.5 ', fetch: f });
  assert.deepEqual(await list(), ['llama3.2', 'qwen2.5']);
  assert.equal(calls.length, 0);
});

test('ollamaModels: without the env list, names come from /api/tags, asked at most once a minute, failures included', async () => {
  let now = 1_000_000;
  const { f, calls } = jsonFetch({ models: [{ name: 'mistral:7b' }, { model: 'phi4' }, { nope: 1 }] });
  const list = ollamaModels({ baseUrl: 'http://o:11434', envModels: '', fetch: f, now: () => now });
  assert.deepEqual(await list(), ['mistral:7b', 'phi4']);
  assert.deepEqual(await list(), ['mistral:7b', 'phi4']);
  assert.equal(calls.length, 1, 'second call within a minute is served from cache');
  assert.equal(calls[0].url, 'http://o:11434/api/tags');
  now += 61_000;
  await list();
  assert.equal(calls.length, 2, 'refetched after a minute');

  const down = { f: async () => { throw new TypeError('fetch failed'); }, n: 0 };
  const dead = ollamaModels({ baseUrl: 'http://o:11434', envModels: '', fetch: down.f, now: () => now });
  assert.deepEqual(await dead(), []);
  assert.deepEqual(await dead(), []);
  const bad = jsonFetch({ error: 'nope' }, 500);
  assert.deepEqual(await ollamaModels({ baseUrl: 'http://o', envModels: '', fetch: bad.f, now: () => now })(), []);
});

test('ndjsonParser: lines split at any byte, a final line without a newline, and blank lines ignored', () => {
  const text = '{"a":1}\n\n{"b":"é"}\n{"c":3}';
  const bytes = enc.encode(text);
  for (let cut = 1; cut < bytes.length; cut++) {
    const dec = new TextDecoder();
    const p = ndjsonParser();
    const got = [...p.push(dec.decode(bytes.subarray(0, cut), { stream: true })), ...p.push(dec.decode(bytes.subarray(cut), { stream: true }), true)];
    assert.deepEqual(got.map((e) => e.data), ['{"a":1}', '{"b":"é"}', '{"c":3}'], `cut ${cut}`);
  }
});

test('complete: Gemini maps assistant to model, skips thought parts, and bills candidates plus thinking tokens', async () => {
  const j = jsonFetch({
    candidates: [{ content: { parts: [{ text: 'secret', thought: true }, { text: 'Answer' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 9, thoughtsTokenCount: 4 },
  });
  const messages = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }];
  const out = await complete({ provider: 'google', key: 'AIzaKey', model: 'gemini-3.5-flash', system: 'sys', messages, maxTokens: 20, fetch: j.f });
  assert.deepEqual(out, { text: 'Answer', inputTokens: 40, outputTokens: 13 });
  assert.equal(j.calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent');
  assert.equal(j.calls[0].init.headers['x-goog-api-key'], 'AIzaKey');
  assert.deepEqual(j.calls[0].body.contents.map((c) => c.role), ['user', 'model', 'user']);
  assert.deepEqual(j.calls[0].body.systemInstruction, { parts: [{ text: 'sys' }] });
});

test('complete: Gemini with no usage counts reports undefined, so the caller bills the worst case', async () => {
  const j = jsonFetch({ candidates: [{ content: { parts: [{ text: 'x' }] } }] });
  const out = await complete({ provider: 'google', key: 'AIzaKey', model: 'gemini-3.5-flash', messages: [{ role: 'user', content: 'a' }], maxTokens: 20, fetch: j.f });
  assert.equal(out.inputTokens, undefined);
  assert.equal(out.outputTokens, undefined);
});

test('complete: Mistral sends max_tokens and reads usage; Ollama sends stream false and reads the counts', async () => {
  const m = jsonFetch({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 5, completion_tokens: 2 } });
  const out = await complete({ provider: 'mistral', key: 'Ab3dEf7hIj1kLm9nOp2qRs4t', model: 'mistral-5-nano', messages: [{ role: 'user', content: 'a' }], maxTokens: 30, fetch: m.f });
  assert.deepEqual(out, { text: 'ok', inputTokens: 5, outputTokens: 2 });
  assert.equal(m.calls[0].body.max_tokens, 30);
  assert.equal(m.calls[0].body.stream, undefined);

  const o = jsonFetch({ message: { content: 'hi there' }, prompt_eval_count: 7, eval_count: 3, done: true });
  const local = await complete({ provider: 'ollama', key: '', model: 'llama3.2', messages: [{ role: 'user', content: 'a' }], maxTokens: 30, baseUrl: 'http://o:11434', fetch: o.f });
  assert.deepEqual(local, { text: 'hi there', inputTokens: 7, outputTokens: 3 });
  assert.equal(o.calls[0].url, 'http://o:11434/api/chat');
  assert.equal(o.calls[0].body.stream, false);
});

test('prices: Gemini over-200k tier switches on the prompt count; Ollama models are not in the table', () => {
  assert.equal(PRICES['gemini-3.1-pro-preview'].provider, 'google');
  assert.deepEqual(priceFor('gemini-3.1-pro-preview', 200000), { provider: 'google', in: 2, out: 12, over: { above: 200000, in: 4, out: 18 } });
  assert.equal(priceFor('gemini-3.1-pro-preview', 200001).in, 4);
  assert.equal(PRICES['llama3.2'], undefined);
});
