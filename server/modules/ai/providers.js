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

export async function complete({ provider, key, model, system, messages, maxTokens, fetch }) {
  const name = NAMES[provider];
  const [url, auth, body] = provider === 'anthropic'
    ? ['https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      { model, max_tokens: maxTokens, ...(system ? { system } : {}), messages }]
    : ['https://api.openai.com/v1/chat/completions', { authorization: `Bearer ${key}` },
      { model, max_completion_tokens: maxTokens, messages: system ? [{ role: 'system', content: system }, ...messages] : messages }];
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

// Never echoes the provider's body or the key. 401 is 502 to our client so it isn't mistaken for a Kiln sign-in failure.
function failure(name, status) {
  if (status === 401) return new HttpError(502, `The key was rejected by ${name}. Check it in AI settings.`);
  if (status === 429) return new HttpError(429, `${name} is rate limiting this key. Try again in a minute.`);
  return new HttpError(502, `${name} returned HTTP ${status}`);
}
