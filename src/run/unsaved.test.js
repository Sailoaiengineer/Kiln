import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUntitled, unsavedRunPlan, effectiveLanguage, extensionFor, monacoIdFor, suggestedName, runnableLanguage, notRunnableText } from './unsaved.js';

const LIST = [{ id: 'python', extensions: ['.py'] }, { id: 'c', extensions: ['.c'] }];

test('isUntitled matches only the Untitled-N names, also in a folder', () => {
  assert.equal(isUntitled('Untitled-1'), true);
  assert.equal(isUntitled('src/Untitled-12'), true);
  assert.equal(isUntitled('Untitled-1.py'), false);
  assert.equal(isUntitled('main.py'), false);
  assert.equal(isUntitled(null), false);
});

test('unsavedRunPlan: remembered wins, then a sure guess, a website asks to save, else the list', () => {
  assert.deepEqual(unsavedRunPlan('c', { id: 'python', sure: true }), { action: 'run', language: 'c' });
  assert.deepEqual(unsavedRunPlan(undefined, { id: 'python', sure: true }), { action: 'run', language: 'python' });
  assert.deepEqual(unsavedRunPlan(undefined, { id: 'html', sure: true }), { action: 'save' });
  assert.deepEqual(unsavedRunPlan(undefined, { id: 'python', sure: false }), { action: 'ask' });
  assert.deepEqual(unsavedRunPlan(undefined, { id: null, sure: false }), { action: 'ask' });
  assert.deepEqual(unsavedRunPlan(undefined, null), { action: 'ask' });
});

test('effectiveLanguage and extensions map to the right names', () => {
  assert.equal(effectiveLanguage('c', { id: 'python', sure: true }), 'c');
  assert.equal(effectiveLanguage(undefined, { id: 'python', sure: false }), null);
  assert.equal(extensionFor('python', LIST), '.py');
  assert.equal(extensionFor('html', LIST), '.html');
  assert.equal(extensionFor(null, LIST), '');
  assert.equal(monacoIdFor('.py'), 'python');
  assert.equal(monacoIdFor(''), 'plaintext');
});

test('suggestedName gives main.<ext>, index.html for a website, and a free number', () => {
  assert.equal(suggestedName('python', () => false, LIST), 'main.py');
  assert.equal(suggestedName('python', (n) => n === 'main.py', LIST), 'main-2.py');
  assert.equal(suggestedName('html', () => false, LIST), 'index.html');
  assert.equal(suggestedName('html', (n) => n === 'index.html', LIST), 'index-2.html');
  assert.equal(suggestedName(null, () => false, LIST), '');
});

test('runnableLanguage finds the language by extension, and null for files Kiln cannot run', () => {
  assert.equal(runnableLanguage('src/app.PY', LIST)?.id, 'python');
  assert.equal(runnableLanguage('README.md', LIST), null);
  assert.equal(runnableLanguage('Untitled-1', LIST), null);
  assert.equal(runnableLanguage('main.py', undefined), null);
  assert.match(notRunnableText('site/index.html'), /^index\.html is a web page/);
  assert.equal(notRunnableText('README.md'), 'README.md can’t run. Pick a file to run.');
});
