import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUntitled, unsavedRunPlan, effectiveLanguage, extensionFor, monacoIdFor, suggestedName, websitePage, namesPage, nameToSave, runnableLanguage, notRunnableText, pickOrder } from './unsaved.js';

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
  assert.deepEqual(unsavedRunPlan('html', { id: 'python', sure: true }), { action: 'save' }); // picked as a website in the list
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

test('unsavedRunPlan: a tab picked as HTML saves as a website, even with a sure code guess', () => {
  assert.deepEqual(unsavedRunPlan('html', { id: 'python', sure: true }), { action: 'save' });
  assert.deepEqual(unsavedRunPlan('html', null), { action: 'save' });
});

test('websitePage: a page is its own page; a css or js file opens the page that names it', () => {
  const pages = [{ path: 'about.html', text: '<p>About</p>' }, { path: 'index.html', text: '<link href="css/style.css"><script src="app.js"></script>' }];
  assert.equal(websitePage('index.html', []), 'index.html');
  assert.equal(websitePage('about.html', pages), 'about.html');
  assert.equal(websitePage('css/style.css', pages), 'index.html');
  assert.equal(websitePage('app.js', pages), 'index.html');
  assert.equal(websitePage('tool.js', pages), null);
  assert.equal(websitePage('p.js', pages), null, 'part of another name is not a link');
  assert.equal(websitePage('notes.md', pages), null);
  assert.equal(websitePage('Untitled-1', pages), null);
});

test('namesPage: only a missing document or window counts', () => {
  assert.equal(namesPage('ReferenceError: document is not defined'), true);
  assert.equal(namesPage('ReferenceError: window is not defined'), true);
  assert.equal(namesPage("NameError: name 'window' is not defined"), false);
  assert.equal(namesPage('hello'), false);
});

test('nameToSave adds the language extension only when there is none, and refuses bad names', () => {
  assert.equal(nameToSave('prog', '.py'), 'prog.py');
  assert.equal(nameToSave(' prog.c ', '.py'), 'prog.c');
  assert.equal(nameToSave('.gitignore', '.py'), '.gitignore');
  assert.equal(nameToSave('mysite', extensionFor('html', LIST)), 'mysite.html');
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

test('runnableLanguage finds the language by extension, and null for files Kiln cannot run', () => {
  assert.equal(runnableLanguage('src/app.PY', LIST)?.id, 'python');
  assert.equal(runnableLanguage('README.md', LIST), null);
  assert.equal(runnableLanguage('Untitled-1', LIST), null);
  assert.equal(runnableLanguage('main.py', undefined), null);
  assert.match(notRunnableText('site/index.html'), /^index\.html is a web page/);
  assert.equal(notRunnableText('README.md'), 'README.md can’t run. Pick a file to run.');
});

test('pickOrder: the likely language, then installed ones in their order, then the rest', () => {
  const list = [{ id: 'html' }, { id: 'rust', available: false }, { id: 'c' }, { id: 'python' }];
  assert.deepEqual(pickOrder(list, 'python').map((l) => l.id), ['python', 'html', 'c', 'rust']);
  assert.deepEqual(pickOrder(list, 'rust').map((l) => l.id), ['html', 'c', 'python', 'rust']);
});
