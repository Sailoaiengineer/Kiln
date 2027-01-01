import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORMAT_LANGUAGES, FORMAT_EXTENSION, formatPath, registerFormatters } from './format.js';
import { FORMATTERS } from '../../server/modules/run/format.js';

test('every language the client formats has a formatter on the server', () => {
  for (const id of Object.values(FORMAT_LANGUAGES)) assert.ok(Object.hasOwn(FORMATTERS, id), id);
});

test('the extension the client sends for an unnamed tab is one the server formatter accepts', () => {
  for (const id of Object.values(FORMAT_LANGUAGES)) assert.ok(FORMATTERS[id].extensions.includes(FORMAT_EXTENSION[id]), id);
});

test('an unnamed tab is checked as a file of its language, a named file as it is', () => {
  assert.equal(formatPath('Untitled-2', 'go'), 'Untitled-2.go');
  assert.equal(formatPath('src/Untitled-1', 'elixir'), 'src/Untitled-1.ex');
  assert.equal(formatPath('main.go', 'go'), 'main.go');
});

test('the request names the file by its project path, not by the model URI', async (t) => {
  globalThis.localStorage ??= { getItem: () => null }; // api.js reads the session token
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => { sent.push(JSON.parse(init.body)); return new Response('{"text":"x"}', { headers: { 'content-type': 'application/json' } }); });
  const providers = {};
  registerFormatters({ languages: { registerDocumentFormattingEditProvider: (id, p) => { providers[id] = p; } } }, () => 'p_1', () => 'Untitled-1');
  const model = { uri: { path: '/__untitled/1' }, getValue: () => 'package main', getFullModelRange: () => null };
  const edits = await providers.go.provideDocumentFormattingEdits(model);
  assert.equal(sent[0]?.path, 'Untitled-1.go');
  assert.equal(edits[0].text, 'x');
});
