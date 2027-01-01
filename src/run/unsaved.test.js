import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUntitled, unsavedRunPlan, effectiveLanguage, extensionFor, monacoIdFor, suggestedName, websitePage, namesPage, nameToSave, runnableLanguage, notRunnableText, pickOrder, modelLanguageFor, languageForModel, languageChoices, wantsUntitledHint } from './unsaved.js';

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

const SERVER = [
  { id: 'python', name: 'Python', extensions: ['.py'] },
  { id: 'bash', name: 'Bash', extensions: ['.sh', '.bash'] },
  { id: 'racket', name: 'Racket', extensions: ['.rkt'], available: false },
];

test('New Text File lists every language, not only the ones Run knows', () => {
  const list = languageChoices(SERVER);
  const ids = list.map((l) => l.id);
  for (const id of ['python', 'bash', 'racket', 'html', 'markdown', 'yaml', 'scheme', 'json', 'haskell']) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes('shell'), "Bash runs .sh files, so Kiln's Shell entry would be the same language twice");
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(list.find((l) => l.id === 'markdown').runs, false);
  assert.equal(list.find((l) => l.id === 'python').runs, true);
  assert.equal(list.find((l) => l.id === 'racket').available, false, 'the server\'s own fields stay');
  assert.deepEqual(ids.slice(0, 3), [...ids].sort((a, b) => list.find((l) => l.id === a).name.localeCompare(list.find((l) => l.id === b).name, 'en', { sensitivity: 'base' })).slice(0, 3));
  assert.ok(languageChoices(null).length > 80, 'the list works before the server answers');
});

test('a language Run does not know is kept for colours and Save As, and Run says it cannot run it', () => {
  assert.deepEqual(unsavedRunPlan('markdown', null, SERVER), { action: 'cant' });
  assert.deepEqual(unsavedRunPlan('python', null, SERVER), { action: 'run', language: 'python' });
  assert.deepEqual(unsavedRunPlan('html', null, SERVER), { action: 'save' });
  assert.deepEqual(unsavedRunPlan('markdown', null), { action: 'run', language: 'markdown' }, 'without the list, as before');
  assert.equal(extensionFor('markdown', SERVER), '.md');
  assert.equal(extensionFor('python', SERVER), '.py');
});

test("editor languages and Kiln's languages map both ways", () => {
  assert.equal(modelLanguageFor(null, SERVER), 'plaintext');
  assert.equal(modelLanguageFor('bash', SERVER), 'shell');
  assert.equal(modelLanguageFor('python', SERVER), 'python');
  assert.equal(modelLanguageFor('markdown', SERVER), 'markdown');
  assert.equal(modelLanguageFor('html', SERVER), 'html');
  assert.equal(modelLanguageFor('vue', SERVER), 'vue', "an installed extension's language, picked in VS Code's list, stays");
  assert.equal(modelLanguageFor('bash', null), 'plaintext', 'a run language before the list loads');
  assert.equal(languageForModel('shell', SERVER), 'bash');
  assert.equal(languageForModel('python', SERVER), 'python');
  assert.equal(languageForModel('markdown', SERVER), 'markdown');
  assert.equal(languageForModel('plaintext', SERVER), null);
  assert.equal(languageForModel('html', SERVER), 'html');
});

test('wantsUntitledHint: only an empty Untitled file still in plain text', () => {
  assert.equal(wantsUntitledHint('Untitled-1', 'plaintext', 0), true);
  assert.equal(wantsUntitledHint('Untitled-1', undefined, 0), true);
  assert.equal(wantsUntitledHint('Untitled-1', 'python', 0), false); // a language was picked: the hint would still say "Select a language"
  assert.equal(wantsUntitledHint('Untitled-1', 'plaintext', 3), false);
  assert.equal(wantsUntitledHint('main.py', 'plaintext', 0), false);
});
