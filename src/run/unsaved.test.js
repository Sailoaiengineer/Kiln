import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUntitled, unsavedRunPlan, effectiveLanguage, extensionFor, monacoIdFor, suggestedName, nameToSave } from './unsaved.js';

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

test('nameToSave adds the language extension only when there is none, and refuses bad names', () => {
  assert.equal(nameToSave('prog', '.py'), 'prog.py');
  assert.equal(nameToSave(' prog.c ', '.py'), 'prog.c');
  assert.equal(nameToSave('.gitignore', '.py'), '.gitignore');
  assert.equal(nameToSave('src/app', '.py'), 'src/app.py');
  assert.equal(nameToSave('notes', ''), 'notes');
  assert.throws(() => nameToSave('', '.py'), /Type a file name/);
  assert.throws(() => nameToSave('src/', '.py'), /Type a file name/);
  assert.throws(() => nameToSave('a\\b.py', '.py'), /not allowed/);
  assert.throws(() => nameToSave('a//b', ''), /not allowed/);
  assert.throws(() => nameToSave('../x', ''), /not allowed/);
  assert.throws(() => nameToSave('Untitled-3', ''), /other than Untitled-N/);
  assert.equal(nameToSave('Untitled-3', '.py'), 'Untitled-3.py');
});
