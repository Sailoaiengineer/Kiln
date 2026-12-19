// Provider and model labels for the AI settings and the model picker. Pure: no DOM. Prices are USD per million tokens,
// as the server's /api/ai/models reports them.

// [value, label] in the order the settings list shows them. Ollama is listed only when the server reports it enabled.
export const PROVIDERS = [
  ['anthropic', 'Anthropic API'],
  ['openai', 'OpenAI API'],
  ['google', 'Google Gemini API'],
  ['mistral', 'Mistral API'],
  ['ollama', 'Ollama (local)'],
];

export const providerChoices = (ollamaEnabled) => PROVIDERS.filter(([v]) => v !== 'ollama' || ollamaEnabled);

// Ollama has no key to paste.
export const keyNeeded = (provider) => provider !== 'ollama';

const money = (n) => `$${Number(n)}`;

// "gemini-3.5-flash · $1.5 in / $9 out per 1M". Over-threshold prices are appended when the model has them.
export function modelLabel(m) {
  if (m.provider === 'ollama') return `${m.id} · Local model, no cost`;
  const base = `${m.id} · ${money(m.in)} in / ${money(m.out)} out per 1M`;
  if (!m.over) return base;
  const k = Number(m.over.above) / 1000;
  return `${base} · above ${k}k input tokens ${money(m.over.in)} / ${money(m.over.out)}`;
}

// Labels for the models of one provider, for the settings page.
export const modelLines = (models, provider) => (models ?? []).filter((m) => m.provider === provider).map(modelLabel);
