import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { checkPath, listTree, readFile, createFile, renameFile, deleteFile, observeFiles, filesMap } from './files.js';

const project = (...paths) => {
  const doc = new Y.Doc();
  for (const p of paths) createFile(doc, p, `// ${p}`);
  return doc;
};

test('listTree: folders first, sorted, same node shape as data.js tree', () => {
  const doc = project('README.md', 'src/main.js', 'src/components/Header.tsx', 'src/components/Chat.tsx', 'tools/bake.py', '.gitignore');
  assert.deepEqual(listTree(doc), [
    { type: 'dir', name: 'src', path: 'src', children: [
      { type: 'dir', name: 'components', path: 'src/components', children: [
        { type: 'file', name: 'Chat.tsx', path: 'src/components/Chat.tsx' },
        { type: 'file', name: 'Header.tsx', path: 'src/components/Header.tsx' },
      ] },
      { type: 'file', name: 'main.js', path: 'src/main.js' },
    ] },
    { type: 'dir', name: 'tools', path: 'tools', children: [
      { type: 'file', name: 'bake.py', path: 'tools/bake.py' },
    ] },
    { type: 'file', name: '.gitignore', path: '.gitignore' },
    { type: 'file', name: 'README.md', path: 'README.md' },
  ]);
});

test('listTree: empty project is an empty array', () => {
  assert.deepEqual(listTree(new Y.Doc()), []);
});

test('listTree: hide() leaves files out of the tree', () => {
  const doc = project('main.py', 'Untitled-1');
  assert.deepEqual(listTree(doc, (p) => p.startsWith('Untitled-')).map((n) => n.path), ['main.py']);
});

test('createFile / readFile: content, default empty content, missing file is null', () => {
  const doc = new Y.Doc();
  createFile(doc, 'a/b.txt', 'hello');
  createFile(doc, 'empty.txt');
  assert.equal(readFile(doc, 'a/b.txt'), 'hello');
  assert.equal(readFile(doc, 'empty.txt'), '');
  assert.equal(readFile(doc, 'nope.txt'), null);
});

test('createFile: refuses duplicates and clashes between files and folders', () => {
  const doc = project('src/a.js', 'top.js');
  assert.throws(() => createFile(doc, 'src/a.js'), /exists/);
  assert.throws(() => createFile(doc, 'src'), /exists/); // folder name taken by a file below it
  assert.throws(() => createFile(doc, 'top.js/inner.js'), /exists/); // parent segment is a file
});

test('renameFile keeps content and is a single transaction', () => {
  const doc = new Y.Doc();
  createFile(doc, 'old.js', 'const x = 1;');
  let updates = 0;
  doc.on('update', () => updates++);
  renameFile(doc, 'old.js', 'new/name.js');
  assert.equal(updates, 1);
  assert.equal(readFile(doc, 'old.js'), null);
  assert.equal(readFile(doc, 'new/name.js'), 'const x = 1;');
});

test('renameFile: errors on missing source or taken target, no-op on same path', () => {
  const doc = project('a.js', 'b.js');
  assert.throws(() => renameFile(doc, 'missing.js', 'c.js'), /No such file/);
  assert.throws(() => renameFile(doc, 'a.js', 'b.js'), /exists/);
  renameFile(doc, 'a.js', 'a.js');
  assert.equal(readFile(doc, 'a.js'), '// a.js');
});

test('deleteFile removes one file, or every file under a folder prefix only', () => {
  const doc = project('src/a.js', 'src/deep/b.js', 'srcx/c.js', 'top.js');
  assert.equal(deleteFile(doc, 'top.js'), 1);
  assert.equal(deleteFile(doc, 'src'), 2);
  assert.deepEqual(listTree(doc).map((n) => n.path), ['srcx']);
  assert.equal(deleteFile(doc, 'src/none.js'), 0);
});

test('observeFiles fires on add, rename and delete, not on text edits', () => {
  const doc = project('a.js');
  let calls = 0;
  const unsub = observeFiles(doc, () => calls++);
  filesMap(doc).get('a.js').insert(0, 'typing ');
  filesMap(doc).get('a.js').delete(0, 3);
  assert.equal(calls, 0);
  createFile(doc, 'b.js');
  assert.equal(calls, 1);
  renameFile(doc, 'b.js', 'c.js');
  assert.equal(calls, 2);
  deleteFile(doc, 'c.js');
  assert.equal(calls, 3);
  unsub();
  createFile(doc, 'd.js');
  assert.equal(calls, 3);
});

test('observeFiles fires for changes that arrive from another doc', () => {
  const a = new Y.Doc(), b = new Y.Doc();
  let calls = 0;
  observeFiles(b, () => calls++);
  createFile(a, 'remote.js', 'x');
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  assert.equal(calls, 1);
  assert.equal(readFile(b, 'remote.js'), 'x');
});

test('checkPath: accepts clean relative paths, rejects the rest', () => {
  assert.equal(checkPath('src/main.py'), 'src/main.py');
  assert.equal(checkPath('a'.repeat(256)).length, 256);
  for (const bad of ['', '/abs.js', 'trailing/', 'a//b', 'a/../b', '../up', './here', 'a/./b', 'win\\path.js', 'nul\0.js', 'a'.repeat(257), 42, null]) {
    assert.throws(() => checkPath(bad), /Invalid path/, `expected ${JSON.stringify(bad)} to be rejected`);
  }
});

test('file operations validate paths before touching the document', () => {
  const doc = new Y.Doc();
  assert.throws(() => createFile(doc, '../escape.js'), /Invalid path/);
  assert.throws(() => renameFile(doc, 'a.js', '/b.js'), /Invalid path/);
  assert.throws(() => deleteFile(doc, 'a/../b'), /Invalid path/);
  assert.equal(filesMap(doc).size, 0);
});

test('rename preserves concurrent typing, even when the previous name is reused', () => {
  const a = new Y.Doc(), b = new Y.Doc();
  createFile(a, 'a.js', 'one');
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  renameFile(a, 'a.js', 'b.js');
  createFile(a, 'a.js', 'new');
  filesMap(b).get('a.js').insert(3, ' two');
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  for (const doc of [a, b]) {
    assert.equal(readFile(doc, 'b.js'), 'one two');
    assert.equal(readFile(doc, 'a.js'), 'new');
  }
});

test('listTree: extra paths outside the document show as files marked other, never a duplicate', () => {
  const doc = project('a.txt');
  const tree = listTree(doc, () => false, ['a.txt', 'img/chart.png']);
  assert.deepEqual(tree, [
    { type: 'dir', name: 'img', path: 'img', children: [{ type: 'file', name: 'chart.png', path: 'img/chart.png', other: true }] },
    { type: 'file', name: 'a.txt', path: 'a.txt' },
  ]);
});
