import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDERS, providerChoices, keyNeeded, modelLabel, modelLines } from './model-catalog.js';

test('providerChoices: Ollama is listed only when the server reports it enabled', () => {
  assert.deepEqual(providerChoices(false).map(([v]) => v), ['anthropic', 'openai', 'google', 'mistral']);
  assert.deepEqual(providerChoices(true).map(([v]) => v), ['anthropic', 'openai', 'google', 'mistral', 'ollama']);
  assert.equal(PROVIDERS.length, 5);
});

test('keyNeeded: every provider but Ollama takes a key', () => {
  assert.equal(keyNeeded('mistral'), true);
  assert.equal(keyNeeded('google'), true);
  assert.equal(keyNeeded('ollama'), false);
});

test('modelLabel: cloud models show the id and per-million prices; over-threshold prices are appended', () => {
  assert.equal(modelLabel({ id: 'gemini-3.5-flash', provider: 'google', in: 1.5, out: 9 }), 'gemini-3.5-flash · $1.5 in / $9 out per 1M');
  assert.equal(
    modelLabel({ id: 'gemini-3.1-pro-preview', provider: 'google', in: 2, out: 12, over: { above: 200000, in: 4, out: 18 } }),
    'gemini-3.1-pro-preview · $2 in / $12 out per 1M · above 200k input tokens $4 / $18',
  );
  assert.equal(modelLabel({ id: 'mistral-5-nano', provider: 'mistral', in: 0.105, out: 0.3 }), 'mistral-5-nano · $0.105 in / $0.3 out per 1M');
});

test('modelLabel: Ollama models say they are local and cost nothing', () => {
  assert.equal(modelLabel({ id: 'llama3.2', provider: 'ollama' }), 'llama3.2 · Local model, no cost');
});

test('modelLines: only the models of the chosen provider, labelled', () => {
  const models = [
    { id: 'mistral-large-4', provider: 'mistral', in: 0.7, out: 2.1 },
    { id: 'gemini-3.1-flash-lite', provider: 'google', in: 0.25, out: 1.5 },
    { id: 'llama3.2', provider: 'ollama' },
  ];
  assert.deepEqual(modelLines(models, 'mistral'), ['mistral-large-4 · $0.7 in / $2.1 out per 1M']);
  assert.deepEqual(modelLines(models, 'ollama'), ['llama3.2 · Local model, no cost']);
  assert.deepEqual(modelLines(undefined, 'google'), []);
});
