// Provider adapters for the AI gateway. Only provider API keys reach here (key format is checked in index.js).
import { HttpError } from '../../lib/http.js';

// USD per million tokens, input and output. Verified 2026-12-17:
//   Anthropic: https://platform.claude.com/docs/en/about-claude/pricing and
//              https://platform.claude.com/docs/en/models/{opus-5-5,sonnet-5-5,haiku-5-5}/overview
//   OpenAI:    https://developers.openai.com/api/docs/pricing (retrieved 2026-12-16, short-context
//              standard tier) and https://developers.openai.com/api/docs/models/{gpt-6-astra,gpt-6-luna}
//   Google:    https://ai.google.dev/gemini-api/docs/pricing (verified 2026-12-19, standard tier; output includes thinking tokens)
//   Mistral:   https://docs.mistral.ai/inference/pricing (verified 2026-12-19)
// over = higher rates once the prompt exceeds `above` input tokens (Claude Haiku 5.5, Gemini 3.1 Pro).
export const PRICES = {
  'claude-opus-5-5': { provider: 'anthropic', in: 4, out: 20 },
  'claude-sonnet-5-5': { provider: 'anthropic', in: 2, out: 10 },
  'claude-haiku-5-5': { provider: 'anthropic', in: 0.1, out: 0.5, over: { above: 100000, in: 0.5, out: 2.5 } },
  'gpt-6-astra': { provider: 'openai', in: 10, out: 50 },
  'gpt-6-sol': { provider: 'openai', in: 2, out: 10 },
  'gpt-6-luna': { provider: 'openai', in: 0.1, out: 0.5 },
  'gemini-3.1-pro-preview': { provider: 'google', in: 2, out: 12, over: { above: 200000, in: 4, out: 18 } },
  'gemini-3.5-flash': { provider: 'google', in: 1.5, out: 9 },
  'gemini-3.1-flash-lite': { provider: 'google', in: 0.25, out: 1.5 },
  'mistral-large-4': { provider: 'mistral', in: 0.7, out: 2.1 },
  'mistral-5-flash': { provider: 'mistral', in: 0.21, out: 0.6 },
  'mistral-5-nano': { provider: 'mistral', in: 0.105, out: 0.3 },
};

// Ollama runs on the server's own network: no key and no price. Its model names are not in PRICES (see ollamaModels).
export const FREE = { in: 0, out: 0 };

// USD per million tokens is numerically micro-USD per token, so cost in micro-USD = tokens * rate.
export const priceFor = (model, inputTokens) => {
  const p = PRICES[model];
  return p.over && inputTokens > p.over.above ? p.over : p;
};

const NAMES = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google Gemini', mistral: 'Mistral', ollama: 'Ollama' };
const TIMEOUT_MS = 60_000;
const IDLE_MS = 60_000; // streams: longest silence from the provider before we give up
const STREAM_MAX_MS = 10 * 60_000; // streams: longest whole reply
const MODELS_TTL_MS = 60_000; // Ollama model list: at most one /api/tags request a minute
const CHARS_PER_TOKEN = 3.5; // billing estimate for output the provider gave no usage for

// KILN_OLLAMA_URL, checked once at boot. Returns the base URL without a trailing slash, or null when unset.
export function ollamaBase(raw) {
  if (!raw) return null;
  let u;
  try { u = new URL(raw); } catch { throw new Error('KILN_OLLAMA_URL must be an http:// or https:// URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('KILN_OLLAMA_URL must be an http:// or https:// URL');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

// Local model names: KILN_OLLAMA_MODELS when set, else <base>/api/tags. The tags request runs at most once a
// minute, and a failed request counts, so a down server is not polled on every call.
export function ollamaModels({ baseUrl, envModels = '', fetch, now = Date.now }) {
  const fixed = String(envModels).split(',').map((s) => s.trim()).filter(Boolean);
  let cache = null; // { at, list }
  return async () => {
    if (!baseUrl) return [];
    if (fixed.length) return fixed;
    if (cache && now() - cache.at < MODELS_TTL_MS) return cache.list;
    let list = [];
    try {
      const r = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
      const data = r.ok ? await r.json() : {};
      list = (data.models ?? []).map((m) => m.name ?? m.model).filter((n) => typeof n === 'string' && n);
    } catch { list = []; }
    cache = { at: now(), list };
    return list;
  };
}

// Gemini usage: billed output is candidate tokens plus thinking tokens. Undefined where the provider sent no count.
const geminiUsage = (u) => ({
  inputTokens: typeof u?.promptTokenCount === 'number' ? u.promptTokenCount : undefined,
  outputTokens: typeof u?.candidatesTokenCount === 'number' ? u.candidatesTokenCount + (u.thoughtsTokenCount ?? 0) : undefined,
});

// baseUrl is used only for Ollama, and only ever from server config (never from a request).
function request(provider, key, model, system, messages, maxTokens, stream, baseUrl) {
  if (provider === 'anthropic') {
    return ['https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      { model, max_tokens: maxTokens, ...(system ? { system } : {}), messages, ...(stream ? { stream: true } : {}) }];
  }
  if (provider === 'google') {
    return [`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
      { 'x-goog-api-key': key },
      { ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig: { maxOutputTokens: maxTokens } }];
  }
  const withSystem = system ? [{ role: 'system', content: system }, ...messages] : messages;
  if (provider === 'ollama') {
    return [`${baseUrl}/api/chat`, {}, { model, messages: withSystem, stream, options: { num_predict: maxTokens } }];
  }
  // stream_options is left out for Mistral: usage rides on the final chunk anyway, and the OpenAI parser reads it from any chunk.
  if (provider === 'mistral') {
    return ['https://api.mistral.ai/v1/chat/completions', { authorization: `Bearer ${key}` },
      { model, max_tokens: maxTokens, messages: withSystem, ...(stream ? { stream: true } : {}) }];
  }
  return ['https://api.openai.com/v1/chat/completions', { authorization: `Bearer ${key}` },
    { model, max_completion_tokens: maxTokens, messages: withSystem,
      ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}) }];
}

export async function complete({ provider, key, model, system, messages, maxTokens, fetch, baseUrl, signal }) {
  const name = NAMES[provider];
  const [url, auth, body] = request(provider, key, model, system, messages, maxTokens, false, baseUrl);
  let r;
  try {
    const sig = signal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), signal]) : AbortSignal.timeout(TIMEOUT_MS);
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify(body), signal: sig });
  } catch (e) { if (signal?.aborted) { const err = new Error('Aborted'); err.name = 'AbortError'; throw err; } throw new HttpError(502, `Could not reach the ${name} API`); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw failure(name, r.status);
  if (provider === 'anthropic') {
    return { text: (data.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join(''), inputTokens: data.usage?.input_tokens, outputTokens: data.usage?.output_tokens };
  }
  if (provider === 'google') {
    const parts = (data.candidates?.[0]?.content?.parts ?? []).filter((p) => p.thought !== true);
    return { text: parts.map((p) => p.text ?? '').join(''), ...geminiUsage(data.usageMetadata) };
  }
  if (provider === 'ollama') return { text: data.message?.content ?? '', inputTokens: data.prompt_eval_count, outputTokens: data.eval_count };
  return { text: data.choices?.[0]?.message?.content ?? '', inputTokens: data.usage?.prompt_tokens, outputTokens: data.usage?.completion_tokens };
}

// Streams a completion. onOpen() runs once the provider accepts the request, before any delta; onDelta(text) runs per text piece.
// Resolves { text, inputTokens, outputTokens }. A failure throws an HttpError, and a client abort (signal) throws an AbortError;
// both carry `.partial` = { text, inputTokens, outputTokens } of what the provider sent before that. Failures before onOpen carry no partial.
export async function streamComplete({ provider, key, model, system, messages, maxTokens, fetch, signal, onOpen, onDelta, idleMs = IDLE_MS, baseUrl }) {
  const name = NAMES[provider];
  const [url, auth, body] = request(provider, key, model, system, messages, maxTokens, true, baseUrl);
  const acc = { text: '', inputTokens: undefined, outputTokens: undefined };
  const ac = new AbortController(); // upstream fetch: aborted by the client, or when the provider goes quiet
  const stop = () => ac.abort();
  let idle;
  const arm = () => { clearTimeout(idle); idle = setTimeout(stop, idleMs); };
  const deadline = setTimeout(stop, STREAM_MAX_MS); // keep-alive frames re-arm the idle timer, so a stuck stream needs a hard end
  deadline.unref?.();
  const clientGone = () => signal?.aborted === true;
  const cleanup = () => { clearTimeout(idle); clearTimeout(deadline); signal?.removeEventListener('abort', stop); };
  const partial = (err) => Object.assign(err, { partial: acc });
  const upstreamError = () => partial(new HttpError(502, `${name} stopped the response before it finished. Try again.`));
  const abortError = () => partial(new DOMException('The client disconnected', 'AbortError'));
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });

  let r;
  arm();
  try {
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify(body), signal: ac.signal });
  } catch {
    cleanup();
    throw clientGone() ? abortError() : partial(new HttpError(502, `Could not reach the ${name} API`));
  }
  if (!r.ok) { cleanup(); r.body?.cancel().catch(() => {}); throw failure(name, r.status); }
  onOpen?.();

  const reader = r.body.getReader();
  const dec = new TextDecoder();
  const frames = provider === 'ollama' ? ndjsonParser() : sseParser();
  const handle = EVENT_HANDLERS[provider](acc, onDelta);
  const feed = (events) => { for (const ev of events) if (ev.data && handle(ev.data)) return true; return false; };
  let finished = false;
  try {
    for (;;) {
      arm();
      const { done, value } = await reader.read();
      if (feed(done ? frames.push(dec.decode(), true) : frames.push(dec.decode(value, { stream: true })))) { finished = true; break; }
      if (done) break;
    }
  } catch {
    if (clientGone()) throw abortError();
    throw upstreamError();
  } finally {
    cleanup();
    reader.cancel().catch(() => {});
  }
  if (!finished) throw clientGone() ? abortError() : upstreamError();
  return { text: acc.text, inputTokens: acc.inputTokens, outputTokens: acc.outputTokens };
}

// Each handler takes one frame's data string, records usage, emits text, and returns true at the terminal event.
// Anthropic: message_start carries input tokens; message_delta carries the running output count (ignored until then).
function anthropicEvent(acc, onDelta) {
  return (data) => {
    const ev = JSON.parse(data);
    const text = ev.delta?.text;
    if (ev.type === 'message_start') acc.inputTokens = ev.message?.usage?.input_tokens ?? acc.inputTokens;
    else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && typeof text === 'string') { acc.text += text; onDelta(text); }
    else if (ev.type === 'message_delta') { acc.outputTokens = ev.usage?.output_tokens ?? acc.outputTokens; acc.inputTokens = ev.usage?.input_tokens ?? acc.inputTokens; }
    else if (ev.type === 'error') throw new Error('Anthropic error event');
    return ev.type === 'message_stop';
  };
}

// OpenAI and Mistral: usage arrives in a final chunk (OpenAI with empty choices, before [DONE]).
function openaiEvent(acc, onDelta) {
  return (data) => {
    if (data === '[DONE]') return true;
    const ev = JSON.parse(data);
    if (ev.error) throw new Error('OpenAI error event');
    const text = ev.choices?.[0]?.delta?.content;
    if (typeof text === 'string' && text) { acc.text += text; onDelta(text); }
    if (ev.usage) { acc.inputTokens = ev.usage.prompt_tokens; acc.outputTokens = ev.usage.completion_tokens; }
    return false;
  };
}

// Gemini: no [DONE]. The chunk that carries finishReason is the last one, and it also carries the final usage counts.
function googleEvent(acc, onDelta) {
  return (data) => {
    const ev = JSON.parse(data);
    if (ev.error) throw new Error('Google Gemini error event');
    const cand = ev.candidates?.[0];
    for (const p of cand?.content?.parts ?? []) {
      if (typeof p.text === 'string' && p.text && p.thought !== true) { acc.text += p.text; onDelta(p.text); }
    }
    const u = geminiUsage(ev.usageMetadata);
    if (u.inputTokens !== undefined) acc.inputTokens = u.inputTokens;
    if (u.outputTokens !== undefined) acc.outputTokens = u.outputTokens;
    return !!cand?.finishReason;
  };
}

// Ollama: one JSON object per line. The last line has done: true and the token counts (absent when zero).
function ollamaEvent(acc, onDelta) {
  return (data) => {
    const ev = JSON.parse(data);
    if (ev.error) throw new Error('Ollama error event');
    const text = ev.message?.content;
    if (typeof text === 'string' && text) { acc.text += text; onDelta(text); }
    if (typeof ev.prompt_eval_count === 'number') acc.inputTokens = ev.prompt_eval_count;
    if (typeof ev.eval_count === 'number') acc.outputTokens = ev.eval_count;
    return ev.done === true;
  };
}

const EVENT_HANDLERS = { anthropic: anthropicEvent, openai: openaiEvent, mistral: openaiEvent, google: googleEvent, ollama: ollamaEvent };

// SSE parser: feed text in any chunks (splits may fall anywhere, CRLF may be split), get back { event, data } records.
// Lines starting with ':' are comments; other fields other than data and event are ignored; multi-line data joins with '\n'.
// A CR at the end of a chunk waits for the next one (it may be half of CRLF) unless final is set.
export function sseParser() {
  let buf = '';
  let event = '';
  let data = null;
  let out = [];
  const line = (l) => {
    if (l === '') { if (data !== null) out.push({ event: event || 'message', data }); event = ''; data = null; return; }
    if (l[0] === ':') return;
    const i = l.indexOf(':');
    const field = i < 0 ? l : l.slice(0, i);
    const value = i < 0 ? '' : l.slice(i + 1).replace(/^ /, '');
    if (field === 'data') data = data === null ? value : `${data}\n${value}`;
    else if (field === 'event') event = value;
  };
  return {
    push(chunk, final = false) {
      buf += chunk;
      let m;
      while ((m = /\r\n|\r|\n/.exec(buf))) {
        if (m[0] === '\r' && m.index === buf.length - 1 && !final) break;
        line(buf.slice(0, m.index));
        buf = buf.slice(m.index + m[0].length);
      }
      const events = out;
      out = [];
      return events;
    },
  };
}

// NDJSON (Ollama): one JSON object per line. Returns the same { event, data } records as sseParser, so the stream loop is shared.
export function ndjsonParser() {
  let buf = '';
  return {
    push(chunk, final = false) {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop();
      if (final) { lines.push(buf); buf = ''; }
      return lines.map((l) => l.trim()).filter(Boolean).map((data) => ({ event: 'message', data }));
    },
  };
}

// Never echoes the provider's body or the key. 401 and 403 are 502 to our client so they are not mistaken for a Kiln sign-in failure.
// notBilled: a 4xx means the provider refused the request, so nothing was run or charged.
function failure(name, status) {
  const e = status === 401 || status === 403 ? new HttpError(502, `The key was rejected by ${name}. Check it in AI settings.`)
    : status === 429 ? new HttpError(429, `${name} is rate limiting this key. Try again in a minute.`)
      : new HttpError(502, `${name} returned HTTP ${status}`);
  e.notBilled = status >= 400; // an error answer is never charged by the provider; a timeout or dropped connection may be
  return e;
}
