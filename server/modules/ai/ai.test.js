import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';
import { keyBox } from './crypto.js';
import ai from './index.js';
import { openDb, migrate } from '../../lib/db.js';

const ANT = 'sk-ant-api03-Ab3dEf7hIj1kLm9nOp2q'; // format-valid fake keys
const OAI = 'sk-proj-Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk';

// Records every outbound call; reply(call) returns { status?, body } and may throw to simulate a network failure.
function fakeFetch(reply) {
  const calls = [];
  const f = async (url, init) => {
    const call = { url, headers: init.headers, body: JSON.parse(init.body) };
    calls.push(call);
    const { status = 200, body } = reply(call);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { f, calls };
}
const claudeOk = () => ({ body: { content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 1000, output_tokens: 200 } } });

async function setup(overrides = {}) {
  const t = await boot(overrides);
  const db = t.ctx.db;
  const owner = makeUser(db, 'Alex');
  const grantee = makeUser(db, 'Jamie');
  const outsider = makeUser(db, 'Sam');
  addMember(db, makeProject(db, owner.user.id), grantee.user.id, 'Editor');
  const notes = [];
  t.ctx.services.projects = { notify: (uid, msg) => notes.push({ uid, ...msg }) };
  const api = t.api;
  const addKey = async (provider = 'anthropic', key = ANT) => (await api('POST', '/api/ai/keys', { provider, label: 'Team key', key }, owner.token)).data;
  const grant = (keyId, userId = grantee.user.id, cap = 20) => api('POST', '/api/ai/grants', { keyId, userId, monthlyCapUsd: cap }, owner.token);
  const accept = (grantId) => api('POST', `/api/ai/grants/${grantId}/accept`, undefined, grantee.token);
  const chat = (token, body) => api('POST', '/api/ai/chat', body, token);
  return { t, db, api, owner, grantee, outsider, notes, addKey, grant, accept, chat, close: t.close };
}

test('crypto: round trip, fresh IV per seal, tamper and wrong key rejected, bad secret refused', () => {
  const box = keyBox('ab'.repeat(32));
  const a = box.seal('secret-value');
  assert.equal(box.open(a), 'secret-value');
  assert.notEqual(a, box.seal('secret-value'));
  const tampered = Buffer.from(a, 'base64');
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => box.open(tampered.toString('base64')));
  assert.throws(() => keyBox('cd'.repeat(32)).open(a));
  for (const bad of [undefined, '', 'abc', 'zz'.repeat(32), 'ab'.repeat(31)]) assert.throws(() => keyBox(bad), /64 hex/);
});

test('module init refuses a missing or malformed secret key', () => {
  // Direct init call: a failing createApp would leave earlier modules' timers running (sync module) and hang the runner.
  for (const secretKey of [null, 'short']) assert.throws(() => ai.init({ config: { secretKey } }), /64 hex/);
});

test('keys: stored encrypted, never returned, bad formats refused, only owner deletes', async () => {
  const s = await setup();
  try {
    const created = await s.api('POST', '/api/ai/keys', { provider: 'anthropic', label: 'Team', key: ANT }, s.owner.token);
    assert.equal(created.status, 200);
    assert.equal(created.data.hint, `sk-ant-…${ANT.slice(-4)}`);
    const listed = await s.api('GET', '/api/ai/keys', undefined, s.owner.token);
    assert.equal(listed.data.length, 1);
    for (const text of [JSON.stringify(created.data), JSON.stringify(listed.data)]) assert.ok(!text.includes(ANT));
    const raw = JSON.stringify(s.db.prepare('SELECT * FROM ai_keys').all());
    assert.ok(!raw.includes(ANT) && !raw.includes('api03'), 'raw row must not contain the key');
    assert.equal((await s.api('GET', '/api/ai/keys', undefined, s.grantee.token)).data.length, 0);

    const refused = [
      { provider: 'anthropic', key: 'sk-ant-oat01-' + 'a'.repeat(40) }, // Claude Pro/Max OAuth token
      { provider: 'anthropic', key: 'sk-ant-sid01-' + 'a'.repeat(40) }, // claude.ai session
      { provider: 'openai', key: ANT },
      { provider: 'openai', key: 'sk-short' },
      { provider: 'anthropic', key: OAI },
      { provider: 'nvidia', key: OAI },
      { provider: 'constructor', key: OAI },
      { provider: 'openai', key: OAI, label: '' },
    ];
    for (const body of refused) {
      const label = body.label ?? 'Team';
      const r = await s.api('POST', '/api/ai/keys', { label, ...body }, s.owner.token);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.ok(!JSON.stringify(r.data).includes(body.key ?? ''), 'error must not echo the key');
    }
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ai_keys').get().n, 1);

    assert.equal((await s.api('DELETE', `/api/ai/keys/${created.data.id}`, undefined, s.grantee.token)).status, 404);
    assert.equal((await s.api('DELETE', `/api/ai/keys/${created.data.id}`, undefined, s.owner.token)).status, 200);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ai_keys').get().n, 0);
  } finally { await s.close(); }
});

test('grants: only owner grants, only grantee accepts, shared project and cap bounds enforced', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    assert.equal((await s.api('POST', '/api/ai/grants', { keyId: key.id, userId: s.grantee.user.id, monthlyCapUsd: 5 }, s.grantee.token)).status, 404);
    assert.equal((await s.grant(key.id, s.outsider.user.id)).status, 403);
    assert.equal((await s.grant(key.id, s.owner.user.id)).status, 400);
    for (const cap of [0.49, 1001, '5', null]) assert.equal((await s.grant(key.id, s.grantee.user.id, cap)).status, 400, String(cap));

    const g = await s.grant(key.id, s.grantee.user.id, 5);
    assert.equal(g.status, 200);
    assert.equal(g.data.status, 'pending');
    assert.equal((await s.grant(key.id)).status, 409);
    assert.deepEqual(s.notes.map((n) => n.uid), [s.grantee.user.id]);
    assert.deepEqual((await s.api('GET', '/api/ai/sources', undefined, s.grantee.token)).data, []);

    assert.equal((await s.accept(g.data.id)).status, 200);
    assert.equal((await s.api('POST', `/api/ai/grants/${g.data.id}/accept`, undefined, s.owner.token)).status, 403);
    assert.equal((await s.api('POST', `/api/ai/grants/${g.data.id}/accept`, undefined, s.outsider.token)).status, 404);
    assert.equal((await s.accept(g.data.id)).status, 409);
    assert.ok(s.notes.some((n) => n.uid === s.owner.user.id), 'owner is told when the grant is accepted');

    assert.equal((await s.api('PATCH', `/api/ai/grants/${g.data.id}`, { monthlyCapUsd: 9 }, s.grantee.token)).status, 403);
    assert.equal((await s.api('PATCH', `/api/ai/grants/${g.data.id}`, { monthlyCapUsd: 9 }, s.owner.token)).data.monthlyCapUsd, 9);
    const given = (await s.api('GET', '/api/ai/grants', undefined, s.owner.token)).data;
    assert.equal(given.given[0].monthlyCapUsd, 9);
    assert.equal(given.received.length, 0);
    const received = (await s.api('GET', '/api/ai/grants', undefined, s.grantee.token)).data;
    assert.equal(received.received[0].status, 'accepted');
    assert.equal(received.given.length, 0);

    assert.equal((await s.api('DELETE', `/api/ai/grants/${g.data.id}`, undefined, s.outsider.token)).status, 404);
    assert.equal((await s.api('DELETE', `/api/ai/grants/${g.data.id}`, undefined, s.owner.token)).status, 200);
    assert.deepEqual((await s.api('GET', '/api/ai/grants', undefined, s.owner.token)).data.given, []);
    assert.equal((await s.grant(key.id)).data.status, 'pending', 'a revoked grant can be granted again');
  } finally { await s.close(); }
});

test('chat with own key: provider request, cost from usage, usage recorded; OpenAI and tiered Haiku pricing', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    const mock = fakeFetch(claudeOk);
    s.t.ctx.fetch = mock.f;
    const r = await s.chat(s.owner.token, { sourceId: key.id, model: 'claude-opus-5-5', system: 'be brief', messages: [{ role: 'user', content: 'hello' }], maxTokens: 100 });
    assert.equal(r.status, 200);
    assert.equal(r.data.text, 'hi');
    assert.deepEqual(r.data.usage, { inputTokens: 1000, outputTokens: 200 });
    assert.equal(r.data.costUsd, 0.008); // 1000 x $4 + 200 x $20 per million
    assert.equal(r.data.remainingUsd, null);
    const call = mock.calls[0];
    assert.equal(call.url, 'https://api.anthropic.com/v1/messages');
    assert.equal(call.headers['x-api-key'], ANT);
    assert.equal(call.headers['anthropic-version'], '2023-06-01');
    assert.equal(call.body.max_tokens, 100);
    assert.equal(call.body.system, 'be brief');
    const row = s.db.prepare('SELECT * FROM ai_usage').get();
    assert.equal(row.user_id, s.owner.user.id);
    assert.equal(row.key_id, key.id);
    assert.equal(row.cost_microusd, 8000);
    assert.equal((await s.api('GET', '/api/ai/sources', undefined, s.owner.token)).data[0].usedUsd, 0.008);

    const oai = await s.addKey('openai', OAI);
    const oaiMock = fakeFetch(() => ({ body: { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 500, completion_tokens: 100 } } }));
    s.t.ctx.fetch = oaiMock.f;
    const o = await s.chat(s.owner.token, { sourceId: oai.id, model: 'gpt-6-luna', system: 'sys', messages: [{ role: 'user', content: 'hi' }], maxTokens: 50 });
    assert.equal(o.status, 200);
    assert.equal(o.data.costUsd, 0.0001); // 500 x $0.10 + 100 x $0.50 per million
    assert.equal(oaiMock.calls[0].url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(oaiMock.calls[0].headers.authorization, `Bearer ${OAI}`);
    assert.equal(oaiMock.calls[0].body.max_completion_tokens, 50);
    assert.equal(oaiMock.calls[0].body.messages[0].role, 'system');

    const haiku = await s.addKey('anthropic', 'sk-ant-api03-Qq1Ww2Ee3Rr4Tt5Yy6Uu7Ii8');
    s.t.ctx.fetch = fakeFetch(() => ({ body: { content: [{ type: 'text', text: 'long' }], usage: { input_tokens: 150000, output_tokens: 1000 } } })).f;
    const h = await s.chat(s.owner.token, { sourceId: haiku.id, model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'x' }], maxTokens: 10 });
    assert.equal(h.data.costUsd, 0.0775); // over 100k prompt tokens: 150000 x $0.50 + 1000 x $2.50 per million
  } finally { await s.close(); }
});

test('chat refuses unknown models, provider mismatch, bad messages and unknown sources before calling out', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    const mock = fakeFetch(claudeOk);
    s.t.ctx.fetch = mock.f;
    const base = { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 };
    const bad = [
      [{ ...base, model: 'gpt-9' }, 400],
      [{ ...base, model: 'constructor' }, 400],
      [{ ...base, model: 'gpt-6-luna' }, 400],
      [{ ...base, messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] }, 400],
      [{ ...base, messages: [] }, 400],
      [{ ...base, messages: [{ role: 'system', content: 'a' }] }, 400],
      [{ ...base, maxTokens: 5000 }, 400],
      [{ ...base, sourceId: 'nope' }, 404],
    ];
    for (const [body, status] of bad) assert.equal((await s.chat(s.owner.token, body)).status, status, JSON.stringify(body));
    assert.equal(mock.calls.length, 0);
    assert.equal((await s.chat(null, base)).status, 401);
  } finally { await s.close(); }
});

test('chat with an accepted grant spends the grant; pending, revoked and outside users get 404', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    const mock = fakeFetch(claudeOk);
    s.t.ctx.fetch = mock.f;
    const g = (await s.grant(key.id, s.grantee.user.id, 20)).data;
    const body = { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 100 };
    assert.equal((await s.chat(s.grantee.token, body)).status, 404, 'pending grant is not usable');
    await s.accept(g.id);
    const r = await s.chat(s.grantee.token, body);
    assert.equal(r.status, 200);
    assert.equal(r.data.remainingUsd, 19.992);
    assert.equal(s.db.prepare('SELECT user_id FROM ai_usage').get().user_id, s.grantee.user.id);
    const src = (await s.api('GET', '/api/ai/sources', undefined, s.grantee.token)).data;
    assert.deepEqual(src.map((x) => [x.id, x.usedUsd, x.capUsd, x.ownerName]), [[key.id, 0.008, 20, 'Alex']]);
    assert.equal((await s.chat(s.outsider.token, body)).status, 404);
    await s.api('DELETE', `/api/ai/grants/${g.id}`, undefined, s.owner.token);
    assert.equal((await s.chat(s.grantee.token, body)).status, 404, 'revoked grant is not usable');
  } finally { await s.close(); }
});

test('monthly cap: 402 before the provider is called, then spend counts toward the cap', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    const mock = fakeFetch(claudeOk);
    s.t.ctx.fetch = mock.f;
    await s.accept((await s.grant(key.id, s.grantee.user.id, 0.5)).data.id);
    const huge = await s.chat(s.grantee.token, { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'x'.repeat(390000) }], maxTokens: 4096 });
    assert.equal(huge.status, 402);
    assert.match(huge.data.error, /Monthly cap reached/);
    assert.equal(mock.calls.length, 0, 'provider must not be called');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ai_usage').get().n, 0);

    const small = await s.chat(s.grantee.token, { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 100 });
    assert.equal(small.status, 200);
    assert.equal(mock.calls.length, 1);
    assert.equal(small.data.remainingUsd, 0.492);
  } finally { await s.close(); }
});

test('usage counts per UTC calendar month: last month is ignored, this month is counted', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    s.t.ctx.fetch = fakeFetch(claudeOk).f;
    await s.accept((await s.grant(key.id, s.grantee.user.id, 0.5)).data.id);
    const now = new Date();
    const insert = (at, cost) => s.db.prepare("INSERT INTO ai_usage (id, key_id, user_id, model, input_tokens, output_tokens, cost_microusd, at) VALUES (?,?,?,?,0,0,?,?)")
      .run(`old_${at}_${cost}`, key.id, s.grantee.user.id, 'claude-opus-5-5', cost, at);
    insert(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15), 499000);
    const ok = await s.chat(s.grantee.token, { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 100 });
    assert.equal(ok.status, 200, 'last month does not count against this month');
    const src = (await s.api('GET', '/api/ai/sources', undefined, s.grantee.token)).data;
    assert.equal(src[0].usedUsd, 0.008);

    insert(Date.now(), 499000);
    const blocked = await s.chat(s.grantee.token, { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 1024 });
    assert.equal(blocked.status, 402, 'this month does count');
  } finally { await s.close(); }
});

test('provider errors map to clean messages, never leak the key, and release the reservation', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    const body = { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 };
    s.t.ctx.fetch = fakeFetch(() => ({ status: 401, body: { error: { message: `invalid x-api-key ${ANT}` } } })).f;
    const rejected = await s.chat(s.owner.token, body);
    assert.equal(rejected.status, 502);
    assert.equal(rejected.data.error, 'The key was rejected by Anthropic. Check it in AI settings.');
    assert.ok(!JSON.stringify(rejected.data).includes(ANT));
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ai_usage').get().n, 0, 'failed call is not billed');

    s.t.ctx.fetch = fakeFetch(() => ({ status: 429, body: { error: { message: 'slow down' } } })).f;
    const limited = await s.chat(s.owner.token, body);
    assert.equal(limited.status, 429);
    assert.match(limited.data.error, /rate limiting/);

    s.t.ctx.fetch = async () => { throw new TypeError('fetch failed'); };
    const down = await s.chat(s.owner.token, body);
    assert.equal(down.status, 502);
    assert.equal(down.data.error, 'Could not reach the Anthropic API');
  } finally { await s.close(); }
});

test('chat rate limit: 20 requests a minute per user', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    s.t.ctx.fetch = fakeFetch(claudeOk).f;
    const body = { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 };
    for (let i = 0; i < 20; i++) assert.equal((await s.chat(s.owner.token, body)).status, 200);
    assert.equal((await s.chat(s.owner.token, body)).status, 429);
  } finally { await s.close(); }
});

test('deleting a key revokes its grants at once; services.ai.sourcesFor matches the sources route', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    s.t.ctx.fetch = fakeFetch(claudeOk).f;
    await s.accept((await s.grant(key.id, s.grantee.user.id, 20)).data.id);
    assert.equal((await s.chat(s.grantee.token, { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 })).status, 200);
    assert.deepEqual(s.t.ctx.services.ai.sourcesFor(s.owner.user.id), (await s.api('GET', '/api/ai/sources', undefined, s.owner.token)).data);
    assert.equal(s.t.ctx.services.ai.sourcesFor(s.grantee.user.id).length, 1);

    assert.equal((await s.api('DELETE', `/api/ai/keys/${key.id}`, undefined, s.owner.token)).status, 200);
    assert.deepEqual((await s.api('GET', '/api/ai/sources', undefined, s.grantee.token)).data, []);
    assert.equal((await s.api('GET', '/api/ai/grants', undefined, s.grantee.token)).data.received.length, 0);
    assert.equal((await s.chat(s.grantee.token, { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 })).status, 404);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ai_usage WHERE key_id IS NULL').get().n, 1, 'usage history is kept');
  } finally { await s.close(); }
});

test('monthly cap: a non-English prompt cannot overspend a grant in one request (input estimate is an upper bound)', async () => {
  // Estimating tokens as chars/3.5 undercounts CJK text, which bills about one token per character.
  // 330k CJK characters (about 1 MB of JSON, the body limit) pass the chars/3.5 pre-check against a $0.50 cap, then the provider bills 330k input tokens.
  const s = await setup();
  try {
    const key = await s.addKey();
    const mock = fakeFetch(() => ({ body: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 330000, output_tokens: 10 } } }));
    s.t.ctx.fetch = mock.f;
    await s.accept((await s.grant(key.id, s.grantee.user.id, 0.5)).data.id);
    const body = { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: '漢'.repeat(330000) }], maxTokens: 1024 };
    const first = await s.chat(s.grantee.token, body);
    assert.equal(first.status, 402, 'the pre-check must refuse a request whose worst-case cost exceeds the cap');
    assert.equal(mock.calls.length, 0, 'provider must not be called');
    const spent = s.db.prepare('SELECT COALESCE(SUM(cost_microusd), 0) AS s FROM ai_usage').get().s;
    assert.equal(spent, 0);
  } finally { await s.close(); }
});

test('a grant stops working once grantee and key owner no longer share a project', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    s.t.ctx.fetch = fakeFetch(claudeOk).f;
    await s.accept((await s.grant(key.id, s.grantee.user.id, 20)).data.id);
    const body = { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 };
    assert.equal((await s.chat(s.grantee.token, body)).status, 200);
    s.db.prepare('DELETE FROM members WHERE user_id = ?').run(s.grantee.user.id);
    assert.deepEqual((await s.api('GET', '/api/ai/sources', undefined, s.grantee.token)).data, []);
    assert.equal((await s.chat(s.grantee.token, body)).status, 404);
    assert.equal(s.t.ctx.services.ai.sourcesFor(s.grantee.user.id).length, 0);
    assert.equal(s.t.ctx.services.ai.sourcesFor(s.owner.user.id).length, 1, 'the owner keeps their own key');
  } finally { await s.close(); }
});

test('a non-stream call that times out stays charged at its worst case; a provider refusal is not charged', async () => {
  const s = await setup();
  try {
    const key = await s.addKey();
    const body = { sourceId: key.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 4096 };
    s.t.ctx.fetch = async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
    assert.equal((await s.chat(s.owner.token, body)).status, 502);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ai_usage WHERE cost_microusd > 0').get().n, 1, 'the provider may have run it, so the reservation stays');
    s.t.ctx.fetch = fakeFetch(() => ({ status: 400, body: { error: { message: 'bad request' } } })).f;
    assert.equal((await s.chat(s.owner.token, body)).status, 502);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ai_usage').get().n, 1, 'a refused request is not billed');
  } finally { await s.close(); }
});

const GEM = 'AIzaSyFakeFakeFakeFakeFakeFakeFakeFake';
const MIS = 'Ab3dEf7hIj1kLm9nOp2qRs4t';
const rejected = () => ({ status: 401, body: { error: { message: `bad key ${GEM} ${MIS}` } } });

test('module init refuses a malformed KILN_OLLAMA_URL', () => {
  assert.throws(() => ai.init({ config: { secretKey: 'ab'.repeat(32), ollamaUrl: 'file:///etc/passwd' } }), /KILN_OLLAMA_URL/);
});

test('gemini and mistral: keys are format-checked and encrypted; the model list carries prices and the over-200k tier', async () => {
  const s = await setup();
  try {
    assert.equal((await s.api('POST', '/api/ai/keys', { provider: 'google', label: 'G', key: ANT }, s.owner.token)).status, 400);
    assert.equal((await s.api('POST', '/api/ai/keys', { provider: 'mistral', label: 'M', key: OAI }, s.owner.token)).status, 400);
    const g = await s.api('POST', '/api/ai/keys', { provider: 'google', label: 'Gemini', key: GEM }, s.owner.token);
    assert.equal(g.status, 200);
    assert.equal(g.data.hint, `AIz…${GEM.slice(-4)}`);
    assert.equal((await s.api('POST', '/api/ai/keys', { provider: 'mistral', label: 'Mistral', key: MIS }, s.owner.token)).status, 200);
    assert.ok(!JSON.stringify(s.db.prepare('SELECT * FROM ai_keys').all()).includes(GEM), 'raw row must not contain the key');

    const cat = (await s.api('GET', '/api/ai/models', undefined, s.owner.token)).data;
    assert.deepEqual(cat.ollama, { enabled: false });
    const byId = Object.fromEntries(cat.models.map((m) => [m.id, m]));
    assert.deepEqual([byId['gemini-3.1-pro-preview'].in, byId['gemini-3.1-pro-preview'].out, byId['gemini-3.1-pro-preview'].over], [2, 12, { above: 200000, in: 4, out: 18 }]);
    assert.deepEqual([byId['gemini-3.1-flash-lite'].provider, byId['gemini-3.1-flash-lite'].in, byId['gemini-3.1-flash-lite'].out], ['google', 0.25, 1.5]);
    assert.deepEqual([byId['mistral-5-nano'].provider, byId['mistral-5-nano'].in, byId['mistral-5-nano'].out], ['mistral', 0.105, 0.3]);
    assert.equal(cat.models.some((m) => m.provider === 'ollama'), false);
  } finally { await s.close(); }
});

test('gemini: cost uses the over-200k tier on prompt tokens and bills thinking tokens as output', async () => {
  const s = await setup();
  try {
    const key = await s.addKey('google', GEM);
    const body = { sourceId: key.id, model: 'gemini-3.1-pro-preview', messages: [{ role: 'user', content: 'x' }], maxTokens: 10 };
    const mock = fakeFetch(() => ({ body: { candidates: [{ content: { parts: [{ text: 'big' }] } }], usageMetadata: { promptTokenCount: 250000, candidatesTokenCount: 1000, thoughtsTokenCount: 500 } } }));
    s.t.ctx.fetch = mock.f;
    const big = await s.chat(s.owner.token, body);
    assert.equal(big.status, 200);
    assert.equal(big.data.costUsd, 1.027); // 250000 x $4 + 1500 x $18 per million
    assert.deepEqual(big.data.usage, { inputTokens: 250000, outputTokens: 1500 });
    assert.match(mock.calls[0].url, /models\/gemini-3\.1-pro-preview:generateContent$/);
    assert.equal(mock.calls[0].headers['x-goog-api-key'], GEM);

    s.t.ctx.fetch = fakeFetch(() => ({ body: { candidates: [{ content: { parts: [{ text: 'small' }] } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 300 } } })).f;
    const small = await s.chat(s.owner.token, body);
    assert.equal(small.data.costUsd, 0.008); // 1000 x $2 + 500 x $12 per million, base tier
    assert.deepEqual(s.db.prepare('SELECT cost_microusd FROM ai_usage ORDER BY at, id').all().map((r) => r.cost_microusd), [1027000, 8000]);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ai_usage WHERE input_tokens = 0 AND output_tokens = 0').get().n, 0);
  } finally { await s.close(); }
});

test('mistral: cost from usage; a Mistral model on an Anthropic source is refused before any call', async () => {
  const s = await setup();
  try {
    const key = await s.addKey('mistral', MIS);
    const mock = fakeFetch(() => ({ body: { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 500, completion_tokens: 100 } } }));
    s.t.ctx.fetch = mock.f;
    const r = await s.chat(s.owner.token, { sourceId: key.id, model: 'mistral-5-flash', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 });
    assert.equal(r.status, 200);
    assert.equal(r.data.costUsd, 0.000165); // 500 x $0.21 + 100 x $0.60 per million
    assert.equal(mock.calls[0].url, 'https://api.mistral.ai/v1/chat/completions');
    assert.equal(mock.calls[0].body.max_tokens, 10);
    assert.equal(mock.calls[0].headers.authorization, `Bearer ${MIS}`);

    const anthropic = await s.addKey();
    const n = mock.calls.length;
    assert.equal((await s.chat(s.owner.token, { sourceId: anthropic.id, model: 'mistral-5-flash', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 })).status, 400);
    assert.equal(mock.calls.length, n);
  } finally { await s.close(); }
});

test('gemini and mistral: 401 and 403 say the key was rejected, 429 says rate limited, a dropped network says unreachable; a refusal is not billed', async () => {
  const s = await setup();
  try {
    const g = await s.addKey('google', GEM);
    const m = await s.addKey('mistral', MIS);
    const cases = [
      [g, 'google', 'gemini-3.1-flash-lite', { status: 401, body: rejected().body }, 502, 'The key was rejected by Google Gemini. Check it in AI settings.'],
      [g, 'google', 'gemini-3.1-flash-lite', { status: 403, body: {} }, 502, 'The key was rejected by Google Gemini. Check it in AI settings.'],
      [g, 'google', 'gemini-3.1-flash-lite', { status: 429, body: {} }, 429, 'Google Gemini is rate limiting this key. Try again in a minute.'],
      [m, 'mistral', 'mistral-5-nano', { status: 401, body: rejected().body }, 502, 'The key was rejected by Mistral. Check it in AI settings.'],
      [m, 'mistral', 'mistral-5-nano', { status: 429, body: {} }, 429, 'Mistral is rate limiting this key. Try again in a minute.'],
    ];
    for (const [src, , model, reply, status, message] of cases) {
      s.t.ctx.fetch = fakeFetch(() => reply).f;
      const r = await s.chat(s.owner.token, { sourceId: src.id, model, messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 });
      assert.equal(r.status, status, message);
      assert.equal(r.data.error, message);
      assert.ok(!JSON.stringify(r.data).includes(GEM) && !JSON.stringify(r.data).includes(MIS), 'no key in the error');
    }
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ai_usage').get().n, 0, 'refused calls are not billed');

    s.t.ctx.fetch = async () => { throw new TypeError('fetch failed'); };
    const down = await s.chat(s.owner.token, { sourceId: g.id, model: 'gemini-3.1-flash-lite', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 });
    assert.equal(down.status, 502);
    assert.equal(down.data.error, 'Could not reach the Google Gemini API');
  } finally { await s.close(); }
});

test('ollama is off unless KILN_OLLAMA_URL is set: not listed, no key row, models refused, no outbound call', async () => {
  const s = await setup();
  try {
    const mock = fakeFetch(claudeOk);
    s.t.ctx.fetch = mock.f;
    const cat = (await s.api('GET', '/api/ai/models', undefined, s.owner.token)).data;
    assert.deepEqual(cat.ollama, { enabled: false });
    assert.equal(cat.models.some((m) => m.provider === 'ollama'), false);
    assert.equal((await s.api('POST', '/api/ai/keys', { provider: 'ollama', label: 'Local' }, s.owner.token)).status, 400);
    const key = await s.addKey();
    const r = await s.chat(s.owner.token, { sourceId: key.id, model: 'llama3.2', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 });
    assert.equal(r.status, 400);
    assert.equal(r.data.error, 'Unknown model');
    assert.equal(mock.calls.length, 0);
  } finally { await s.close(); }
});

test('ollama on: keyless source, the URL comes only from config, grants and caps apply but cost is zero', async () => {
  const s = await setup({ ollamaUrl: 'http://ollama.internal:11434', ollamaModels: 'llama3.2, qwen2.5' });
  try {
    const mock = fakeFetch(() => ({ body: { message: { content: 'hi' }, done: true, prompt_eval_count: 30, eval_count: 4 } }));
    s.t.ctx.fetch = mock.f;
    const created = await s.api('POST', '/api/ai/keys', { provider: 'ollama', label: 'Office GPU', key: 'ignored-by-server', baseUrl: 'http://evil.example' }, s.owner.token);
    assert.equal(created.status, 200);
    assert.equal(created.data.provider, 'ollama');
    assert.equal(created.data.hint, 'local');
    assert.ok(!JSON.stringify(created.data).includes('evil'));
    assert.equal(s.db.prepare("SELECT enc_key FROM ai_keys WHERE provider = 'ollama'").get().enc_key, '');

    const cat = (await s.api('GET', '/api/ai/models', undefined, s.owner.token)).data;
    assert.deepEqual(cat.ollama, { enabled: true });
    assert.deepEqual(cat.models.filter((m) => m.provider === 'ollama').map((m) => m.id), ['llama3.2', 'qwen2.5']);
    assert.equal(mock.calls.length, 0, 'model names come from the env list, not /api/tags');

    await s.accept((await s.grant(created.data.id, s.grantee.user.id, 0.5)).data.id);
    const r = await s.chat(s.grantee.token, {
      sourceId: created.data.id, model: 'llama3.2', messages: [{ role: 'user', content: 'x'.repeat(300000) }], maxTokens: 4096,
      baseUrl: 'http://evil.example', url: 'http://evil.example', ollamaUrl: 'http://evil.example',
    });
    assert.equal(r.status, 200, 'the USD cap cannot stop a free source: its estimate is $0');
    assert.equal(r.data.costUsd, 0);
    assert.equal(r.data.remainingUsd, 0.5);
    assert.equal(mock.calls[0].url, 'http://ollama.internal:11434/api/chat');
    assert.equal(mock.calls[0].body.model, 'llama3.2');
    assert.equal(mock.calls[0].headers.authorization, undefined);
    assert.equal(s.db.prepare('SELECT cost_microusd FROM ai_usage').get().cost_microusd, 0);

    const cloud = await s.chat(s.grantee.token, { sourceId: created.data.id, model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 });
    assert.equal(cloud.status, 400);
    const n = mock.calls.length;
    assert.equal((await s.chat(s.grantee.token, { sourceId: created.data.id, model: 'llama9', messages: [{ role: 'user', content: 'hi' }], maxTokens: 5 })).status, 400);
    assert.equal(mock.calls.length, n, 'an unlisted model is refused before any call');
  } finally { await s.close(); }
});

test('ollama model names without the env list come from /api/tags, asked at most once a minute', async () => {
  const s = await setup({ ollamaUrl: 'http://ollama.internal:11434' });
  try {
    const seen = [];
    s.t.ctx.fetch = async (url) => { seen.push(url); return new Response(JSON.stringify({ models: [{ name: 'mistral:7b' }] }), { status: 200, headers: { 'content-type': 'application/json' } }); };
    for (let i = 0; i < 3; i++) {
      const cat = (await s.api('GET', '/api/ai/models', undefined, s.owner.token)).data;
      assert.deepEqual(cat.models.filter((m) => m.provider === 'ollama').map((m) => m.id), ['mistral:7b']);
    }
    assert.deepEqual(seen, ['http://ollama.internal:11434/api/tags']);
  } finally { await s.close(); }
});

test('migration ai-002 keeps existing keys, grants and usage, and then accepts the new providers', () => {
  const db = openDb(':memory:');
  db.exec('CREATE TABLE users (id TEXT PRIMARY KEY)');
  migrate(db, [ai.migrations[0]]);
  db.exec(`INSERT INTO users VALUES ('u1'), ('u2');
    INSERT INTO ai_keys (id, owner_id, provider, label, enc_key, hint, created_at) VALUES ('k1', 'u1', 'anthropic', 'Team', 'x', 'sk-ant-…1234', 1);
    INSERT INTO ai_grants (id, key_id, grantee_id, monthly_cap_cents, status, created_at) VALUES ('g1', 'k1', 'u2', 500, 'accepted', 1);
    INSERT INTO ai_usage (id, key_id, user_id, model, input_tokens, output_tokens, cost_microusd, at) VALUES ('use1', 'k1', 'u2', 'claude-opus-5-5', 1, 1, 8, 1);`);
  migrate(db, [ai.migrations[1]]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ai_grants WHERE key_id = ?').get('k1').n, 1, 'grant kept');
  assert.equal(db.prepare('SELECT key_id FROM ai_usage').get().key_id, 'k1', 'usage kept');
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1, 'foreign keys back on');
  db.exec("INSERT INTO ai_keys (id, owner_id, provider, label, enc_key, hint, created_at) VALUES ('k2', 'u1', 'google', 'G', 'x', 'AIz…', 1)");
  assert.throws(() => db.exec("INSERT INTO ai_keys (id, owner_id, provider, label, enc_key, hint, created_at) VALUES ('k3', 'u1', 'nvidia', 'N', 'x', 'n', 1)"), /CHECK/);
});

test('KILN_AI_KEYS=off: no provider key is saved, a key stored earlier is not used, Ollama still works', async () => {
  const s = await setup({ aiKeys: false, ollamaUrl: 'http://ollama.internal:11434', ollamaModels: 'llama3.2' });
  try {
    const mock = fakeFetch(() => ({ body: { message: { content: 'hi' }, done: true, prompt_eval_count: 3, eval_count: 1 } }));
    s.t.ctx.fetch = mock.f;
    const refused = await s.api('POST', '/api/ai/keys', { provider: 'anthropic', label: 'Team key', key: ANT }, s.owner.token);
    assert.equal(refused.status, 400);
    assert.match(refused.data.error, /keeps no AI keys/);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ai_keys').get().n, 0, 'nothing is stored');

    // A row left from before the setting was turned off must not be usable either.
    s.db.prepare('INSERT INTO ai_keys (id, owner_id, provider, label, enc_key, hint, created_at) VALUES (?,?,?,?,?,?,?)')
      .run('key_old', s.owner.user.id, 'anthropic', 'Old key', keyBox(s.t.ctx.config.secretKey).seal(ANT), 'sk-ant…Op2q', Date.now());
    assert.deepEqual((await s.api('GET', '/api/ai/sources', undefined, s.owner.token)).data, []);
    assert.equal((await s.chat(s.owner.token, { sourceId: 'key_old', model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 })).status, 404);
    assert.equal(mock.calls.length, 0);

    const local = await s.api('POST', '/api/ai/keys', { provider: 'ollama', label: 'Office GPU' }, s.owner.token);
    assert.equal(local.status, 200);
    const r = await s.chat(s.owner.token, { sourceId: local.data.id, model: 'llama3.2', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 });
    assert.equal(r.status, 200);
    assert.equal(mock.calls[0].url, 'http://ollama.internal:11434/api/chat');
  } finally { await s.close(); }
});
