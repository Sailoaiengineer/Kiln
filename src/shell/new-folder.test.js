import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextUntitledPath, folderExists, parentDirs, newFileDir } from './new-folder.js';

test('nextUntitledPath picks the first free Untitled-N, including inside a folder', () => {
  const files = new Set(['Untitled-1', 'src/Untitled-1', 'src/Untitled-2']);
  assert.equal(nextUntitledPath(files), 'Untitled-2');
  assert.equal(nextUntitledPath(files, 'src'), 'src/Untitled-3');
  assert.equal(nextUntitledPath(files, 'docs/'), 'docs/Untitled-1');
});

test('folderExists is true when a file lives under that path', () => {
  const files = new Set(['src/main.js', 'README.md']);
  assert.equal(folderExists(files, 'src'), true);
  assert.equal(folderExists(files, 'docs'), false);
  assert.equal(folderExists(files, 'README.md'), true);
});

test('parentDirs lists each ancestor folder of a file path', () => {
  assert.deepEqual(parentDirs('src/components/Header.tsx'), ['src', 'src/components']);
  assert.deepEqual(parentDirs('README.md'), []);
});

test('newFileDir uses the selected folder, the folder of a selected file, or the root', () => {
  assert.equal(newFileDir({}), '');
  assert.equal(newFileDir({ selected: { kind: 'dir', path: 'src' } }), 'src');
  assert.equal(newFileDir({ selected: { kind: 'file', path: 'src/main.js' } }), 'src');
  assert.equal(newFileDir({ selected: { kind: 'file', path: 'README.md' } }), '');
  assert.equal(newFileDir({ active: 'src/components/Header.tsx' }), 'src/components');
  assert.equal(newFileDir({ selected: { kind: 'dir', path: 'docs' }, active: 'src/main.js' }), 'docs');
});
