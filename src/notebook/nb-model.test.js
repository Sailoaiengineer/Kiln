import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNotebook, serializeNotebook, newCell, addOutput, outputView, notebookLanguage, stripAnsi } from './nb-model.js';
import { renderMarkdown } from './markdown.js';

const JUPYTER = `{
 "cells": [
  {
   "cell_type": "markdown",
   "id": "intro",
   "metadata": {},
   "source": [
    "# Title\\n",
    "Some text"
   ]
  },
  {
   "cell_type": "code",
   "execution_count": 1,
   "id": "c-1",
   "metadata": {},
   "outputs": [
    {
     "name": "stdout",
     "output_type": "stream",
     "text": [
      "hi\\n"
     ]
    }
   ],
   "source": [
    "print('hi')"
   ]
  }
 ],
 "metadata": {
  "kernelspec": {
   "display_name": "Python 3",
   "language": "python",
   "name": "python3"
  }
 },
 "nbformat": 4,
 "nbformat_minor": 5
}
`;

test('a notebook saved by Jupyter is read and written back byte for byte', () => {
  const { nb, error } = parseNotebook(JUPYTER);
  assert.equal(error, undefined);
  assert.equal(nb.cells[0].source, '# Title\nSome text');
  assert.equal(nb.cells[1].outputs[0].text[0], 'hi\n');
  assert.equal(serializeNotebook(nb), JUPYTER);
});

test('an empty file is a new notebook; old ones get cell ids; bad files say why', () => {
  const fresh = parseNotebook('').nb;
  assert.deepEqual([fresh.nbformat, fresh.nbformat_minor, fresh.cells.length], [4, 5, 0]);
  assert.equal(JSON.parse(serializeNotebook(fresh)).nbformat, 4);
  fresh.cells.push(newCell('markdown'));
  assert.deepEqual(JSON.parse(serializeNotebook(fresh)).cells[0].source, []);
  const old = parseNotebook(JSON.stringify({ cells: [{ cell_type: 'code', source: 'x', outputs: [] }, { cell_type: 'code', source: 'y' }], metadata: {}, nbformat: 4, nbformat_minor: 2 })).nb;
  assert.equal(old.nbformat_minor, 5);
  assert.match(old.cells[0].id, /^[0-9a-f]{8}$/);
  assert.notEqual(old.cells[0].id, old.cells[1].id);
  assert.deepEqual(old.cells[1].outputs, []);
  assert.match(parseNotebook('{nope').error, /not valid JSON/);
  assert.match(parseNotebook('{"cells": [], "nbformat": 3}').error, /format 4/);
  assert.match(parseNotebook('[]').error, /no list of cells/);
});

test('outputs: printed pieces join, pictures become data URLs, errors lose their colour codes, HTML is never run', () => {
  const cell = newCell('code');
  addOutput(cell, { output_type: 'stream', name: 'stdout', text: 'a' });
  addOutput(cell, { output_type: 'stream', name: 'stdout', text: 'b\n' });
  addOutput(cell, { output_type: 'stream', name: 'stderr', text: 'warn\n' });
  assert.deepEqual(cell.outputs.map((o) => o.text), ['ab\n', 'warn\n']);
  assert.deepEqual(outputView({ output_type: 'display_data', data: { 'image/png': 'iVBO\nRw==\n', 'text/plain': '<Figure>' } }), { kind: 'image', mime: 'image/png', src: 'data:image/png;base64,iVBORw==' });
  assert.deepEqual(outputView({ output_type: 'error', ename: 'E', evalue: 'v', traceback: ['\x1b[31mValueError\x1b[0m: no'] }), { kind: 'error', text: 'ValueError: no' });
  assert.deepEqual(outputView({ output_type: 'execute_result', data: { 'text/html': '<script>x</script>', 'text/plain': 'df' } }), { kind: 'text', text: 'df' });
  assert.match(outputView({ output_type: 'display_data', data: { 'application/vnd.x': {} } }).text, /only text and pictures/);
  assert.equal(stripAnsi('\x1b[1;32mok\x1b[0m'), 'ok');
  assert.equal(notebookLanguage({ metadata: {} }), 'python');
  // Written as Jupyter does: the stream text as a list of lines.
  const nb = parseNotebook('').nb;
  nb.cells.push(cell);
  assert.deepEqual(JSON.parse(serializeNotebook(nb)).cells[0].outputs[0].text, ['ab\n']);
});

test('Markdown cells: the common parts, and nothing unsafe', () => {
  assert.equal(renderMarkdown('# Hi\n\nSome **bold** and *it* and `x<y`'), '<h1>Hi</h1><p>Some <strong>bold</strong> and <em>it</em> and <code>x&lt;y</code></p>');
  assert.equal(renderMarkdown('- a\n- b\n\n1. one'), '<ul><li>a</li><li>b</li></ul><ol><li>one</li></ol>');
  assert.equal(renderMarkdown('```\n<b>\n```'), '<pre><code>&lt;b&gt;</code></pre>');
  assert.equal(renderMarkdown('[ok](https://example.com) [bad](javascript:alert(1))'), '<p><a href="https://example.com" target="_blank" rel="noopener noreferrer">ok</a> [bad](javascript:alert(1))</p>');
  assert.equal(renderMarkdown('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
  assert.equal(renderMarkdown('> quote\n\n---'), '<blockquote>quote</blockquote><hr>');
  assert.equal(renderMarkdown('snake_case_name'), '<p>snake_case_name</p>');
});
