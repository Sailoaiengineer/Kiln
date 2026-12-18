import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORMAT_LANGUAGES } from './format.js';
import { FORMATTERS } from '../../server/modules/run/format.js';

test('every language the client formats has a formatter on the server', () => {
  for (const id of Object.values(FORMAT_LANGUAGES)) assert.ok(Object.hasOwn(FORMATTERS, id), id);
});
