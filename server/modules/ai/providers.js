// Provider adapters for the AI gateway. Only provider API keys reach here (key format is checked in index.js).
import { HttpError } from '../../lib/http.js';

// USD per million tokens, input and output. Verified 2026-12-17:
//   Anthropic: https://platform.claude.com/docs/en/about-claude/pricing and
//              https://platform.claude.com/docs/en/models/{opus-5-5,sonnet-5-5,haiku-5-5}/overview
//   OpenAI:    https://developers.openai.com/api/docs/pricing (retrieved 2026-12-16, short-context
//              standard tier) and https://developers.openai.com/api/docs/models/{gpt-6-astra,gpt-6-luna}
// over = higher rates once the prompt exceeds `above` input tokens (Claude Haiku 5.5).
export const PRICES = {
  'claude-opus-5-5': { provider: 'anthropic', in: 4, out: 20 },
  'claude-sonnet-5-5': { provider: 'anthropic', in: 2, out: 10 },
  'claude-haiku-5-5': { provider: 'anthropic', in: 0.1, out: 0.5, over: { above: 100000, in: 0.5, out: 2.5 } },
  'gpt-6-astra': { provider: 'openai', in: 10, out: 50 },
  'gpt-6-sol': { provider: 'openai', in: 2, out: 10 },
  'gpt-6-luna': { provider: 'openai', in: 0.1, out: 0.5 },
};

// USD per million tokens is numerically micro-USD per token, so cost in micro-USD = tokens * rate.
export const priceFor = (model, inputTokens) => {
  const p = PRICES[model];
  return p.over && inputTokens > p.over.above ? p.over : p;
};

const NAMES = { anthropic: 'Anthropic', openai: 'OpenAI' };
const TIMEOUT_MS = 60_000;
const IDLE_MS = 60_000; // streams: longest silence from the provider before we give up
const CHARS_PER_TOKEN = 3.5; // billing estimate for output the provider gave no usage for

function request(provider, key, model, system, messages, maxTokens, stream) {
  return provider === 'anthropic'
    ? ['https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      { model, max_tokens: maxTokens, ...(system ? { system } : {}), messages, ...(stream ? { stream: true } : {}) }]
    : ['https://api.openai.com/v1/chat/completions', { authorization: `Bearer ${key}` },
      { model, max_completion_tokens: maxTokens, messages: system ? [{ role: 'system', content: system }, ...messages] : messages,
        ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}) }];
}

export async function complete({ provider, key, model, system, messages, maxTokens, fetch }) {
  const name = NAMES[provider];
  const [url, auth, body] = request(provider, key, model, system, messages, maxTokens, false);
  let r;
  try {
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch { throw new HttpError(502, `Could not reach the ${name} API`); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw failure(name, r.status);
  if (provider === 'anthropic') {
    return { text: (data.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join(''), inputTokens: data.usage?.input_tokens, outputTokens: data.usage?.output_tokens };
  }
  return { text: data.choices?.[0]?.message?.content ?? '', inputTokens: data.usage?.prompt_tokens, outputTokens: data.usage?.completion_tokens };
}

// Streams a completion. onOpen() runs once the provider accepts the request, before any delta; onDelta(text) runs per text piece.
// Resolves { text, inputTokens, outputTokens }. A failure throws an HttpError, and a client abort (signal) throws an AbortError;
// both carry `.partial` = { text, inputTokens, outputTokens } of what the provider sent before that. Failures before onOpen carry no partial.
export async function streamComplete({ provider, key, model, system, messages, maxTokens, fetch, signal, onOpen, onDelta, idleMs = IDLE_MS }) {
  const name = NAMES[provider];
  const [url, auth, body] = request(provider, key, model, system, messages, maxTokens, true);
  const acc = { text: '', inputTokens: undefined, outputTokens: undefined };
  const ac = new AbortController(); // upstream fetch: aborted by the client, or when the provider goes quiet
  const stop = () => ac.abort();
  let idle;
  const arm = () => { clearTimeout(idle); idle = setTimeout(stop, idleMs); };
  const clientGone = () => signal?.aborted === true;
  const cleanup = () => { clearTimeout(idle); signal?.removeEventListener('abort', stop); };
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
  const sse = sseParser();
  const handle = provider === 'anthropic' ? anthropicEvent(acc, onDelta) : openaiEvent(acc, onDelta);
  const feed = (events) => { for (const ev of events) if (ev.data && handle(ev.data)) return true; return false; };
  let finished = false;
  try {
    for (;;) {
      arm();
      const { done, value } = await reader.read();
      if (feed(done ? sse.push(dec.decode(), true) : sse.push(dec.decode(value, { stream: true })))) { finished = true; break; }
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

// Each handler takes one SSE data string, records usage, emits text, and returns true at the terminal event.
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

// OpenAI: usage arrives in a final chunk with empty choices (stream_options.include_usage), just before [DONE].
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

// Never echoes the provider's body or the key. 401 is 502 to our client so it isn't mistaken for a Kiln sign-in failure.
// notBilled: a 4xx means the provider refused the request, so nothing was run or charged.
function failure(name, status) {
  const e = status === 401 ? new HttpError(502, `The key was rejected by ${name}. Check it in AI settings.`)
    : status === 429 ? new HttpError(429, `${name} is rate limiting this key. Try again in a minute.`)
      : new HttpError(502, `${name} returned HTTP ${status}`);
  e.notBilled = status >= 400 && status < 500;
  return e;
}
