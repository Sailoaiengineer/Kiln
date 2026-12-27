// Module: ai. Shared AI through provider API keys (plus an optional local Ollama server): keys encrypted at rest, per-member grants with monthly USD caps.
import { keyBox } from './crypto.js';
import { complete, streamComplete, PRICES, priceFor, FREE, ollamaBase, ollamaModels } from './providers.js';
import { jobsMigration, initJobs } from './jobs.js';
import { HttpError, str } from '../../lib/http.js';
import { newId } from '../../lib/access.js';

const PROVIDERS = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google Gemini', mistral: 'Mistral', ollama: 'Ollama' };
// Ollama has no key: its key row stores an empty secret and is only usable while KILN_OLLAMA_URL is set.
const KEY_FORMATS = {
  anthropic: /^sk-ant-[A-Za-z0-9_-]{20,}$/,
  openai: /^sk-(?!ant-)[A-Za-z0-9_-]{20,}$/,
  google: /^AIza[A-Za-z0-9_-]{30,}$/,
  mistral: /^[A-Za-z0-9]{20,}$/,
};
const KEY_HELP = { anthropic: 'sk-ant-…', openai: 'sk-…', google: 'AIza…', mistral: 'a Mistral key' };
const SUBSCRIPTION = /^sk-ant-(oat|sid)/; // Claude Pro/Max OAuth and claude.ai session tokens: never accepted
const MICRO = 1e6; // micro-USD per USD
const CENT = 1e4; // micro-USD per cent
const MAX_CHARS = 400_000; // whole conversation; keeps input under ~115k tokens, so OpenAI long-context rates never apply
const RATE_MAX = 20;
const RATE_WINDOW_MS = 60_000;
const SSE_HEADERS = { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' };
const TEMPLATE_TOKENS = 4096; // chat-template overhead, generous for up to 100 messages

const monthStart = () => { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
const hint = (k) => `${k.slice(0, k.startsWith('sk-ant-') ? 7 : 3)}…${k.slice(-4)}`;
const capCents = (v) => {
  if (typeof v !== 'number' || !(v >= 0.5 && v <= 1000)) throw new HttpError(400, 'monthlyCapUsd must be a number from 0.5 to 1000');
  return Math.round(v * 100);
};

const jobClosers = new WeakMap();

export default {
  name: 'ai',
  migrations: [{
    id: 'ai-001',
    sql: `
    CREATE TABLE ai_keys (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK (provider IN ('anthropic','openai')),
      label TEXT NOT NULL,
      enc_key TEXT NOT NULL,      -- base64(iv | tag | ciphertext), AES-256-GCM under config.secretKey
      hint TEXT NOT NULL,         -- masked display only
      created_at INTEGER NOT NULL
    );
    CREATE TABLE ai_grants (
      id TEXT PRIMARY KEY,
      key_id TEXT NOT NULL REFERENCES ai_keys(id) ON DELETE CASCADE,
      grantee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      monthly_cap_cents INTEGER NOT NULL CHECK (monthly_cap_cents BETWEEN 50 AND 100000),
      status TEXT NOT NULL CHECK (status IN ('pending','accepted','revoked')),
      created_at INTEGER NOT NULL,
      UNIQUE (key_id, grantee_id)
    );
    CREATE TABLE ai_usage (
      id TEXT PRIMARY KEY,
      key_id TEXT REFERENCES ai_keys(id) ON DELETE SET NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      cost_microusd INTEGER NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX ai_usage_key_at ON ai_usage (key_id, at);`,
  }, {
    // SQLite cannot change a CHECK constraint, so ai_keys is rebuilt to accept the new providers. Grants and usage keep their rows.
    id: 'ai-002',
    fkOff: true,
    sql: `
    CREATE TABLE ai_keys_new (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK (provider IN ('anthropic','openai','google','mistral','ollama')),
      label TEXT NOT NULL,
      enc_key TEXT NOT NULL,
      hint TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    INSERT INTO ai_keys_new (id, owner_id, provider, label, enc_key, hint, created_at) SELECT id, owner_id, provider, label, enc_key, hint, created_at FROM ai_keys;
    DROP TABLE ai_keys;
    ALTER TABLE ai_keys_new RENAME TO ai_keys;`,
  }, jobsMigration],

  init(ctx) {
    const { db, router } = ctx;
    const box = keyBox(ctx.config.secretKey); // throws at startup when the secret is missing or malformed
    const ollama = { baseUrl: ollamaBase(ctx.config.ollamaUrl) }; // throws at startup on a malformed KILN_OLLAMA_URL
    ollama.enabled = ollama.baseUrl !== null;
    const aiKeys = ctx.config.aiKeys !== false; // KILN_AI_KEYS=off: no provider key is saved or used; Ollama is unaffected
    const localModels = ollamaModels({ baseUrl: ollama.baseUrl, envModels: ctx.config.ollamaModels, fetch: (u, o) => (ctx.fetch ?? globalThis.fetch)(u, o) });
    // The key for a source: Ollama sources hold no secret.
    const keyFor = (src) => (src.provider === 'ollama' ? '' : box.open(src.enc_key));
    // Cost is per model rate; Ollama is free. Caps are monthly USD, so a free source never reaches its cap (the per-minute limit still applies).
    const rateOf = (provider, model, tokens) => (provider === 'ollama' ? FREE : priceFor(model, tokens));
    const notify = (userId, text) => ctx.services.projects?.notify?.(userId, { icon: 'key-round', text });
    const sharesProject = (a, b) => !!db.prepare('SELECT 1 FROM members x JOIN members y ON y.project_id = x.project_id WHERE x.user_id = ? AND y.user_id = ?').get(a, b);

    // Micro-USD spent this calendar month (UTC) on a key, optionally by one user.
    const spent = (keyId, userId = null) => db.prepare('SELECT COALESCE(SUM(cost_microusd), 0) AS s FROM ai_usage WHERE key_id = ? AND at >= ? AND (? IS NULL OR user_id = ?)')
      .get(keyId, monthStart(), userId, userId).s;

    const ownKey = (id, userId) => {
      const k = db.prepare('SELECT * FROM ai_keys WHERE id = ? AND owner_id = ?').get(id, userId);
      if (!k) throw new HttpError(404, 'Key not found');
      return k;
    };
    const grantFor = (id, userId) => {
      const g = db.prepare(`SELECT g.id, g.grantee_id, g.status, g.monthly_cap_cents, k.id AS key_id, k.owner_id, k.provider
        FROM ai_grants g JOIN ai_keys k ON k.id = g.key_id WHERE g.id = ? AND (k.owner_id = ? OR g.grantee_id = ?)`).get(id, userId, userId);
      if (!g) throw new HttpError(404, 'Grant not found');
      return g;
    };
    const ownerOnly = (g, userId) => { if (g.owner_id !== userId) throw new HttpError(403, 'Only the key owner can do that'); };
    const keyView = (k) => ({ id: k.id, provider: k.provider, label: k.label, hint: k.hint, createdAt: k.created_at });

    const sourcesFor = (userId) => {
      const live = (k) => (k.provider === 'ollama' ? ollama.enabled : aiKeys); // an Ollama source is listed only while the server has it; provider keys only when aiKeys is on
      const own = db.prepare('SELECT id, provider, label FROM ai_keys WHERE owner_id = ? ORDER BY created_at').all(userId)
        .filter(live).map((k) => ({ id: k.id, label: k.label, provider: k.provider, usedUsd: spent(k.id) / MICRO, capUsd: null })); // own key: spend by everyone on it
      const granted = db.prepare(`SELECT k.id, k.provider, k.label, k.owner_id AS ownerId, ow.name AS ownerName, g.monthly_cap_cents AS cents
        FROM ai_grants g JOIN ai_keys k ON k.id = g.key_id JOIN users ow ON ow.id = k.owner_id
        WHERE g.grantee_id = ? AND g.status = 'accepted' ORDER BY g.created_at`).all(userId)
        .filter(live)
        .filter((k) => sharesProject(userId, k.ownerId)) // a grant ends with the shared project
        .map((k) => ({ id: k.id, label: k.label, provider: k.provider, ownerName: k.ownerName, usedUsd: spent(k.id, userId) / MICRO, capUsd: k.cents / 100 }));
      return [...own, ...granted];
    };
    ctx.services.ai = { sourcesFor };

    // ---- keys
    router.post('/api/ai/keys', ({ body, user }) => {
      if (!Object.hasOwn(PROVIDERS, body.provider)) throw new HttpError(400, `provider must be one of ${Object.keys(PROVIDERS).join(', ')}`);
      const label = str(body.label, 'label', { max: 60 });
      if (body.provider === 'ollama') { // no secret: anything else in the body (a URL, say) is ignored, the server's own URL is used
        if (!ollama.enabled) throw new HttpError(400, 'Ollama is not enabled on this server');
        const row = { id: newId('key_'), provider: 'ollama', label, hint: 'local', created_at: Date.now() };
        db.prepare('INSERT INTO ai_keys (id, owner_id, provider, label, enc_key, hint, created_at) VALUES (?,?,?,?,?,?,?)')
          .run(row.id, user.id, row.provider, row.label, '', row.hint, row.created_at);
        return keyView(row);
      }
      if (!aiKeys) throw new HttpError(400, 'This server keeps no AI keys. Local models through Ollama still work.');
      const key = str(body.key, 'key', { min: 20, max: 300 }).trim();
      if (SUBSCRIPTION.test(key)) throw new HttpError(400, 'Consumer subscription logins (Claude Pro or Max, ChatGPT Plus) cannot be shared. Add a provider API key instead.');
      if (!KEY_FORMATS[body.provider].test(key)) throw new HttpError(400, `Not a ${PROVIDERS[body.provider]} API key. Expected ${KEY_HELP[body.provider]}.`);
      const row = { id: newId('key_'), provider: body.provider, label, hint: hint(key), created_at: Date.now() };
      db.prepare('INSERT INTO ai_keys (id, owner_id, provider, label, enc_key, hint, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(row.id, user.id, row.provider, row.label, box.seal(key), row.hint, row.created_at);
      return keyView(row);
    });

    router.get('/api/ai/keys', ({ user }) => db.prepare('SELECT id, provider, label, hint, created_at FROM ai_keys WHERE owner_id = ? ORDER BY created_at').all(user.id).map(keyView));

    // Grants cascade with the key, so every grantee loses access at once. Usage rows keep their history with key_id null.
    router.delete('/api/ai/keys/:id', ({ params, user }) => {
      ownKey(params.id, user.id);
      db.prepare('DELETE FROM ai_keys WHERE id = ?').run(params.id);
      return { ok: true };
    });

    // ---- grants
    router.post('/api/ai/grants', ({ body, user }) => {
      const key = ownKey(str(body.keyId, 'keyId', { max: 64 }), user.id);
      const granteeId = str(body.userId, 'userId', { max: 64 });
      if (granteeId === user.id) throw new HttpError(400, 'You cannot grant access to yourself');
      if (!sharesProject(user.id, granteeId)) throw new HttpError(403, 'They must share a project with you');
      const cents = capCents(body.monthlyCapUsd);
      const old = db.prepare('SELECT status FROM ai_grants WHERE key_id = ? AND grantee_id = ?').get(key.id, granteeId);
      if (old && old.status !== 'revoked') throw new HttpError(409, 'This person already has a grant on this key');
      const id = newId('gr_');
      const now = Date.now();
      db.prepare(`INSERT INTO ai_grants (id, key_id, grantee_id, monthly_cap_cents, status, created_at) VALUES (?,?,?,?,'pending',?)
        ON CONFLICT (key_id, grantee_id) DO UPDATE SET id = excluded.id, monthly_cap_cents = excluded.monthly_cap_cents, status = 'pending', created_at = excluded.created_at`)
        .run(id, key.id, granteeId, cents, now);
      notify(granteeId, `${user.name} granted you ${PROVIDERS[key.provider]} access, up to $${cents / 100} a month. Accept it in AI settings.`);
      return { id, keyId: key.id, granteeId, monthlyCapUsd: cents / 100, status: 'pending' };
    });

    router.patch('/api/ai/grants/:id', ({ params, body, user }) => {
      const g = grantFor(params.id, user.id);
      ownerOnly(g, user.id);
      if (g.status === 'revoked') throw new HttpError(409, 'Grant is revoked');
      const cents = capCents(body.monthlyCapUsd);
      db.prepare('UPDATE ai_grants SET monthly_cap_cents = ? WHERE id = ?').run(cents, g.id);
      return { id: g.id, monthlyCapUsd: cents / 100, status: g.status };
    });

    // Owner revokes; grantee declines or leaves. Row kept as revoked so a later grant reuses it.
    router.delete('/api/ai/grants/:id', ({ params, user }) => {
      const g = grantFor(params.id, user.id);
      db.prepare("UPDATE ai_grants SET status = 'revoked' WHERE id = ?").run(g.id);
      return { ok: true };
    });

    router.post('/api/ai/grants/:id/accept', ({ params, user }) => {
      const g = grantFor(params.id, user.id);
      if (g.grantee_id !== user.id) throw new HttpError(403, 'Only the grantee can accept');
      if (g.status !== 'pending') throw new HttpError(409, `Grant is ${g.status}`);
      db.prepare("UPDATE ai_grants SET status = 'accepted' WHERE id = ?").run(g.id);
      notify(g.owner_id, `${user.name} accepted your ${PROVIDERS[g.provider]} access.`);
      return { id: g.id, status: 'accepted' };
    });

    router.get('/api/ai/grants', ({ user }) => {
      const cols = `g.id, g.key_id AS keyId, k.label AS keyLabel, k.provider, g.grantee_id AS granteeId, ge.name AS granteeName,
        ow.name AS ownerName, g.monthly_cap_cents AS cents, g.status`;
      const from = 'FROM ai_grants g JOIN ai_keys k ON k.id = g.key_id JOIN users ge ON ge.id = g.grantee_id JOIN users ow ON ow.id = k.owner_id';
      const view = (r) => ({ id: r.id, keyId: r.keyId, keyLabel: r.keyLabel, provider: r.provider, granteeId: r.granteeId, granteeName: r.granteeName,
        ownerName: r.ownerName, monthlyCapUsd: r.cents / 100, status: r.status, usedUsd: spent(r.keyId, r.granteeId) / MICRO });
      const given = db.prepare(`SELECT ${cols} ${from} WHERE k.owner_id = ? AND g.status != 'revoked' ORDER BY g.created_at`).all(user.id).map(view);
      const received = db.prepare(`SELECT ${cols} ${from} WHERE g.grantee_id = ? AND g.status != 'revoked' ORDER BY g.created_at`).all(user.id).map(view);
      return { given, received };
    });

    // ---- sources and chat
    router.get('/api/ai/sources', ({ user }) => sourcesFor(user.id));
    // Prices are per million tokens, USD. Ollama models carry no price: the client shows "Local model, no cost".
    const modelList = async () => {
      const cloud = Object.entries(PRICES).map(([id, p]) => ({ id, provider: p.provider, in: p.in, out: p.out, ...(p.over ? { over: p.over } : {}) }));
      const local = (await localModels()).map((id) => ({ id, provider: 'ollama' }));
      return { models: [...cloud, ...local], ollama: { enabled: ollama.enabled } };
    };
    router.get('/api/ai/models', () => modelList());

    const hits = new Map(); // userId -> request times in the last minute. shortcut: per process, move to shared storage before running several instances
    const allow = (userId) => {
      const now = Date.now();
      const recent = (hits.get(userId) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
      const ok = recent.length < RATE_MAX;
      if (ok) recent.push(now);
      hits.set(userId, recent);
      if (!ok) throw new HttpError(429, 'Too many AI requests. Wait a minute and try again.');
    };

    // Final charge for one call: actual tokens replace the reservation. Returns micro-USD.
    const settle = (usageId, provider, model, inTok, outTok) => {
      const rate = rateOf(provider, model, inTok);
      const cost = Math.round(inTok * rate.in + outTok * rate.out);
      db.prepare('UPDATE ai_usage SET input_tokens = ?, output_tokens = ?, cost_microusd = ? WHERE id = ?').run(inTok, outTok, cost, usageId);
      return cost;
    };

    // Relays the provider's deltas as SSE. Headers go out only once the provider accepts the request, so earlier failures stay JSON errors.
    const streamReply = async (res, { src, model, system, messages, maxTokens, usageId, estIn, capMicro, userId }) => {
      const ac = new AbortController();
      const onClose = () => { if (!res.writableFinished) ac.abort(); }; // client left before the stream ended: stop upstream
      res.once('close', onClose);
      let open = false;
      const sse = (ev) => { if (!res.destroyed) res.write(`data: ${JSON.stringify(ev)}\n\n`); };
      let out;
      try {
        out = await streamComplete({
          provider: src.provider, key: keyFor(src), model, system, messages, maxTokens, fetch: ctx.fetch ?? globalThis.fetch, signal: ac.signal, baseUrl: ollama.baseUrl,
          onOpen: () => { open = true; res.writeHead(200, SSE_HEADERS); res.flushHeaders(); },
          onDelta: (text) => sse({ type: 'delta', text }),
        });
      } catch (e) {
        if (!open) { // nothing accepted by the provider: no charge
          db.prepare('DELETE FROM ai_usage WHERE id = ?').run(usageId);
          if (e.name === 'AbortError') return res.end();
          throw e;
        }
        // Accepted by the provider, so bill what it consumed: input, and at least the output text it produced.
        const p = e.partial ?? {};
        settle(usageId, src.provider, model, p.inputTokens ?? estIn, Math.max(p.outputTokens ?? 0, Math.ceil((p.text ?? '').length / 3.5)));
        if (e.name !== 'AbortError') { // a client that left gets nothing more
          if (!(e instanceof HttpError)) ctx.log?.('error', e);
          sse({ type: 'error', status: e.status ?? 500, message: e instanceof HttpError ? e.message : 'Internal error' });
        }
        return res.end();
      }
      // Provider omitted usage: bill the worst case rather than nothing.
      const inTok = out.inputTokens ?? estIn;
      const outTok = out.outputTokens ?? maxTokens;
      const cost = settle(usageId, src.provider, model, inTok, outTok);
      sse({ type: 'done', usage: { inputTokens: inTok, outputTokens: outTok }, costUsd: cost / MICRO, remainingUsd: capMicro === null ? null : (capMicro - spent(src.id, userId)) / MICRO });
      res.end();
    };

    router.post('/api/ai/chat', async ({ res, body, user }) => {
      allow(user.id);
      const sourceId = str(body.sourceId, 'sourceId', { max: 64 });
      // Cloud models come from PRICES; anything else must be one of the server's Ollama models (fetched only when needed).
      const cloud = Object.hasOwn(PRICES, body.model);
      if (!cloud && !(typeof body.model === 'string' && (await localModels()).includes(body.model))) throw new HttpError(400, 'Unknown model');
      const model = body.model;
      const provider = cloud ? PRICES[model].provider : 'ollama';
      if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > 100) throw new HttpError(400, 'messages must be 1-100 items');
      const messages = body.messages.map((m) => {
        if (m?.role !== 'user' && m?.role !== 'assistant') throw new HttpError(400, 'message role must be user or assistant');
        return { role: m.role, content: str(m.content, 'message content', { max: MAX_CHARS }) };
      });
      if (messages.at(-1).role !== 'user') throw new HttpError(400, 'The last message must be from the user');
      const system = str(body.system, 'system', { max: 20000, optional: true });
      const maxTokens = body.maxTokens ?? 1024;
      if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 4096) throw new HttpError(400, 'maxTokens must be 1-4096');
      const chars = messages.reduce((n, m) => n + m.content.length, system?.length ?? 0);
      if (chars > MAX_CHARS) throw new HttpError(400, `Conversation is over ${MAX_CHARS} characters`);

      // Accepted grant or own key. Pending or revoked grants resolve to nothing.
      const src = db.prepare(`SELECT k.id, k.owner_id, k.provider, k.enc_key, g.monthly_cap_cents AS cents
        FROM ai_keys k LEFT JOIN ai_grants g ON g.key_id = k.id AND g.grantee_id = ? AND g.status = 'accepted'
        WHERE k.id = ? AND (k.owner_id = ? OR g.id IS NOT NULL)`).get(user.id, sourceId, user.id);
      if (!src || (src.owner_id !== user.id && !sharesProject(user.id, src.owner_id))) throw new HttpError(404, 'AI source not found');
      if (src.provider === 'ollama' ? !ollama.enabled : !aiKeys) throw new HttpError(404, 'AI source not found');
      if (provider !== src.provider) throw new HttpError(400, `${model} is not a ${PROVIDERS[src.provider]} model`);

      // Worst case before the call: UTF-8 bytes as input tokens (a token is at least one byte, so this bounds the
      // provider's count for any language; chars/3.5 undercounts CJK text), plus the full output budget.
      // shortcut: output is reserved at maxTokens, so Gemini thinking tokens past it are billed at settle, not reserved, upgrade by reserving a thinking budget for Gemini.
      const estIn = messages.reduce((n, m) => n + Buffer.byteLength(m.content), Buffer.byteLength(system ?? '')) + TEMPLATE_TOKENS;
      const p = rateOf(provider, model, estIn);
      const estCost = Math.ceil(estIn * p.in + maxTokens * p.out);
      const capMicro = src.cents === null ? null : src.cents * CENT;
      if (capMicro !== null) {
        const used = spent(src.id, user.id);
        if (used + estCost > capMicro) {
          throw new HttpError(402, `Monthly cap reached: $${(used / MICRO).toFixed(4)} of $${(capMicro / MICRO).toFixed(2)} used this month, and this request could cost up to $${(estCost / MICRO).toFixed(4)}.`);
        }
      }

      // Reserve the worst case before awaiting anything, so concurrent requests cannot overspend the cap.
      const usageId = newId('use_');
      db.prepare('INSERT INTO ai_usage (id, key_id, user_id, model, input_tokens, output_tokens, cost_microusd, at) VALUES (?,?,?,?,0,0,?,?)')
        .run(usageId, src.id, user.id, model, estCost, Date.now());
      if (body.stream === true) return streamReply(res, { src, model, system, messages, maxTokens, usageId, estIn, capMicro, userId: user.id });
      let out;
      try {
        out = await complete({ provider: src.provider, key: keyFor(src), model, system, messages, maxTokens, fetch: ctx.fetch ?? globalThis.fetch, baseUrl: ollama.baseUrl });
      } catch (e) {
        // Only a provider refusal (4xx) is free. A timeout or dropped connection may still have run the call, so the reservation stays.
        if (e.notBilled) db.prepare('DELETE FROM ai_usage WHERE id = ?').run(usageId);
        throw e;
      }
      // Provider omitted usage: bill the worst case rather than nothing.
      const inTok = out.inputTokens ?? estIn;
      const outTok = out.outputTokens ?? maxTokens;
      const cost = settle(usageId, src.provider, model, inTok, outTok);
      return {
        text: out.text,
        usage: { inputTokens: inTok, outputTokens: outTok },
        costUsd: cost / MICRO,
        remainingUsd: capMicro === null ? null : (capMicro - spent(src.id, user.id)) / MICRO,
      };
    });

    const jobs = initJobs(ctx, { PROVIDERS, PRICES, ollama, localModels, keyFor, rateOf, sharesProject, spent, settle });
    jobClosers.set(ctx, jobs);
  },
  async close(ctx) {
    await jobClosers.get(ctx)?.close();
    jobClosers.delete(ctx);
  },
};
