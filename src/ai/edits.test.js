import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EDIT_INSTRUCTIONS, parseEdits, applyBlocks, stripEdits, summarize, editPathError , parseStreamingEdit } from "./edits.js";

const F = '```';
const fence = (path, body, f = F) => `${f}edit path=${path}\n${body}\n${f}`;
const block = (search, replace) => `<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE`;

test('EDIT_INSTRUCTIONS shows the exact fence and markers', () => {
  assert.match(EDIT_INSTRUCTIONS, /```edit path=src\/main\.py/);
  assert.ok(EDIT_INSTRUCTIONS.includes('<<<<<<< SEARCH\n'));
  assert.ok(EDIT_INSTRUCTIONS.includes('\n=======\n'));
  assert.ok(EDIT_INSTRUCTIONS.includes('>>>>>>> REPLACE'));
});

test('parseEdits: one file, one block', () => {
  const r = parseEdits(`Here is the fix.\n\n${fence('src/main.py', block('old', 'new'))}\n\nDone.`);
  assert.deepEqual(r, { edits: [{ path: 'src/main.py', blocks: [{ search: 'old', replace: 'new' }] }], errors: [] });
});

test('parseEdits: several files keep their order, several blocks per file', () => {
  const text = [
    fence('a.js', `${block('x', 'y')}\n${block('p\nq', 'r')}`),
    'explanation between fences',
    fence('b/c.txt', block('one', 'two')),
    fence('a.js', block('m', 'n')),
  ].join('\n');
  const r = parseEdits(text);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.edits.map((e) => e.path), ['a.js', 'b/c.txt']);
  assert.deepEqual(r.edits[0].blocks, [
    { search: 'x', replace: 'y' },
    { search: 'p\nq', replace: 'r' },
    { search: 'm', replace: 'n' },
  ]);
});

test('parseEdits: CRLF line endings parse like LF', () => {
  const lf = parseEdits(fence('a.txt', block('x\ny', 'z')));
  const crlf = parseEdits(fence('a.txt', block('x\ny', 'z')).replace(/\n/g, '\r\n'));
  assert.deepEqual(crlf, lf);
  assert.deepEqual(crlf.edits[0].blocks[0], { search: 'x\ny', replace: 'z' });
});

test('parseEdits: quoted paths, with single or double quotes', () => {
  assert.equal(parseEdits(fence('"src/my file.py"', block('a', 'b'))).edits[0].path, 'src/my file.py');
  assert.equal(parseEdits(fence("'src/x.py'", block('a', 'b'))).edits[0].path, 'src/x.py');
});

test('parseEdits: tildes and 4-backtick fences; a 4-backtick fence may hold a 3-backtick line', () => {
  assert.equal(parseEdits(fence('a.md', block('a', 'b'), '~~~')).edits[0].path, 'a.md');
  const body = block('```', 'fenced');
  const r = parseEdits(fence('doc.md', body, '````'));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.edits[0].blocks, [{ search: '```', replace: 'fenced' }]);
});

test('parseEdits: a longer closing fence than the opener still closes it; a shorter one does not', () => {
  const longClose = `\`\`\`edit path=a.txt\n${block('a', 'b')}\n\`\`\`\`\n`;
  assert.equal(parseEdits(longClose).edits.length, 1);
  const shortClose = `\`\`\`\`edit path=a.txt\n${block('a', 'b')}\n\`\`\`\n`;
  const r = parseEdits(shortClose);
  assert.equal(r.edits.length, 0);
  assert.equal(r.errors[0].message, 'edit fence is not closed; all its blocks were ignored');
});

test('parseEdits: empty SEARCH means create; empty REPLACE means delete; indentation kept', () => {
  const create = parseEdits(fence('new/file.py', '<<<<<<< SEARCH\n=======\nprint(1)\n>>>>>>> REPLACE'));
  assert.deepEqual(create.edits[0].blocks, [{ search: '', replace: 'print(1)' }]);
  const del = parseEdits(fence('a.py', '<<<<<<< SEARCH\n    gone\n=======\n>>>>>>> REPLACE'));
  assert.deepEqual(del.edits[0].blocks, [{ search: '    gone', replace: '' }]);
});

test('parseEdits: normal code fences are not parsed as edits', () => {
  const text = `Example:\n${F}python\n<<<<<<< SEARCH\nnot an edit\n=======\n>>>>>>> REPLACE\n${F}\n`;
  assert.deepEqual(parseEdits(text), { edits: [], errors: [] });
});

test('parseEdits: a malformed block is dropped and reported, its neighbours are kept', () => {
  const text = fence('a.txt', [
    '<<<<<<< SEARCH', 'bad one', '>>>>>>> REPLACE',
    block('good', 'GOOD'),
  ].join('\n'));
  const r = parseEdits(text);
  assert.deepEqual(r.edits, [{ path: 'a.txt', blocks: [{ search: 'good', replace: 'GOOD' }] }]);
  assert.equal(r.errors.length, 2);
  assert.equal(r.errors[0].path, 'a.txt');
  assert.match(r.errors[0].message, /block 1: missing =======/);
  assert.match(r.errors[1].message, /stray >>>>>>> REPLACE/);
});

test('parseEdits: missing >>>>>>> REPLACE drops that block only', () => {
  const text = fence('a.txt', `<<<<<<< SEARCH\na\n=======\nb\n${block('c', 'd')}`);
  const r = parseEdits(text);
  assert.deepEqual(r.edits[0].blocks, [{ search: 'c', replace: 'd' }]);
  assert.match(r.errors[0].message, /block 1: missing >>>>>>> REPLACE/);
});

test('parseEdits: markers must be exact; decorated markers are not markers', () => {
  // "======= x" is not the split marker, so the block never splits and the REPLACE line is reported.
  const decorated = parseEdits(fence('a.txt', '<<<<<<< SEARCH\na\n======= x\nb\n>>>>>>> REPLACE'));
  assert.equal(decorated.edits.length, 0);
  assert.equal(decorated.errors[0].message, 'block 1: missing ======= before >>>>>>> REPLACE');
  // A marker with leading spaces is plain text: no block starts, so the line is reported as stray.
  const indented = parseEdits(fence('a.txt', ` ${block('a', 'b')}`));
  assert.equal(indented.edits.length, 0);
  assert.ok(indented.errors.some((e) => /stray/.test(e.message)));
});

test('parseEdits: an unclosed fence is ignored whole and reported', () => {
  const r = parseEdits(`${F}edit path=a.txt\n${block('a', 'b')}\n`);
  assert.deepEqual(r.edits, []);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].path, 'a.txt');
});

test('parseEdits: a block outside any edit fence is reported, not applied', () => {
  const r = parseEdits(block('a', 'b'));
  assert.deepEqual(r.edits, []);
  assert.equal(r.errors[0].path, null);
});

test('parseEdits: an edit fence without path= is reported', () => {
  const r = parseEdits(`${F}edit\n${block('a', 'b')}\n${F}`);
  assert.deepEqual(r.edits, []);
  assert.equal(r.errors[0].message, 'edit fence has no path=');
});

test('parseEdits: a fence with no blocks is reported', () => {
  const r = parseEdits(fence('a.txt', 'just prose'));
  assert.deepEqual(r.edits, []);
  assert.equal(r.errors[0].message, 'edit fence has no blocks');
});

test('parseEdits: path traversal and unsafe paths are rejected', () => {
  const bad = ['../x.js', 'a/../../x', '/etc/passwd', 'a\\b.js', 'a/./b', 'a//b', 'C:/x.js', '.git/config', 'sub/.git/hooks/x', 'x\0y', 'a/'];
  for (const p of bad) {
    const r = parseEdits(fence(p, block('a', 'b')));
    assert.deepEqual(r.edits, [], `accepted ${JSON.stringify(p)}`);
    assert.equal(r.errors.length, 1, `no single error for ${JSON.stringify(p)}`);
    assert.match(r.errors[0].message, /^invalid path: /);
  }
});

test('editPathError: accepts ordinary relative paths, enforces 256 characters', () => {
  assert.equal(editPathError('src/main.py'), null);
  assert.equal(editPathError('.github/workflows/ci.yml'), null);
  assert.equal(editPathError('a'.repeat(256)), null);
  assert.match(editPathError('a'.repeat(257)), /longer than 256/);
  assert.match(editPathError('   '), /empty/);
  assert.match(editPathError(42), /empty/);
});

test('parseEdits: path too long is rejected', () => {
  const r = parseEdits(fence('a'.repeat(257), block('a', 'b')));
  assert.deepEqual(r.edits, []);
  assert.match(r.errors[0].message, /longer than 256/);
});

test('parseEdits: non-string input gives no edits', () => {
  assert.deepEqual(parseEdits(undefined), { edits: [], errors: [] });
});

test('applyBlocks: unique match replaces the text', () => {
  assert.deepEqual(applyBlocks('a\nb\nc\n', [{ search: 'b', replace: 'B' }]), { ok: true, text: 'a\nB\nc\n' });
});

test('applyBlocks: not found and ambiguous matches fail with blockIndex', () => {
  const nf = applyBlocks('a\nb\n', [{ search: 'x', replace: 'y' }]);
  assert.deepEqual(nf, { ok: false, reason: 'SEARCH not found', blockIndex: 0 });
  const amb = applyBlocks('x\nx\nx\n', [{ search: 'x', replace: 'y' }]);
  assert.equal(amb.ok, false);
  assert.equal(amb.reason, 'SEARCH matches 3 places');
  assert.equal(amb.blockIndex, 0);
});

test('applyBlocks: overlapping occurrences count as separate matches', () => {
  const r = applyBlocks('aaa', [{ search: 'aa', replace: 'b' }]);
  assert.equal(r.reason, 'SEARCH matches 2 places');
});

test('applyBlocks: blocks apply in order; a later block sees the earlier result', () => {
  const r = applyBlocks('one\ntwo\n', [
    { search: 'one', replace: 'uno' },
    { search: 'uno\ntwo', replace: 'uno\n2' },
  ]);
  assert.deepEqual(r, { ok: true, text: 'uno\n2\n' });
});

test('applyBlocks: a failing later block reports its index and leaves nothing applied', () => {
  const r = applyBlocks('a\nb\n', [{ search: 'a', replace: 'A' }, { search: 'zzz', replace: 'q' }]);
  assert.deepEqual(r, { ok: false, reason: 'SEARCH not found', blockIndex: 1 });
});

test('applyBlocks: empty SEARCH creates a file only when the text is empty', () => {
  assert.deepEqual(applyBlocks('', [{ search: '', replace: 'hello\n' }]), { ok: true, text: 'hello\n' });
  assert.deepEqual(applyBlocks('', [{ search: '', replace: 'a' }, { search: 'a', replace: 'b' }]), { ok: true, text: 'b' });
  const r = applyBlocks('exists\n', [{ search: '', replace: 'x' }]);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'empty SEARCH is only allowed for a new file');
});

test('applyBlocks: CRLF file stays CRLF, and block text is converted before matching', () => {
  const r = applyBlocks('a\r\nb\r\nc\r\n', [{ search: 'a\nb', replace: 'x\ny\nz' }]);
  assert.deepEqual(r, { ok: true, text: 'x\r\ny\r\nz\r\nc\r\n' });
});

test('applyBlocks: CRLF block text matches a CRLF file too', () => {
  const r = applyBlocks('a\r\nb\r\n', [{ search: 'a\r\nb', replace: 'q' }]);
  assert.deepEqual(r, { ok: true, text: 'q\r\n' });
});

test('applyBlocks: LF file keeps LF even when block text has CRLF', () => {
  const r = applyBlocks('a\nb\n', [{ search: 'a', replace: 'x\r\ny' }]);
  assert.deepEqual(r, { ok: true, text: 'x\ny\nb\n' });
});

test('applyBlocks: deleting whole lines removes their line break', () => {
  assert.deepEqual(applyBlocks('a\nb\nc\n', [{ search: 'b', replace: '' }]), { ok: true, text: 'a\nc\n' });
  assert.deepEqual(applyBlocks('a\r\nb\r\nc\r\n', [{ search: 'b', replace: '' }]), { ok: true, text: 'a\r\nc\r\n' });
});

test('applyBlocks: empty block list and malformed blocks fail', () => {
  assert.deepEqual(applyBlocks('x', []), { ok: false, reason: 'no blocks', blockIndex: -1 });
  assert.deepEqual(applyBlocks('x', [{ search: 'x' }]), { ok: false, reason: 'malformed block', blockIndex: 0 });
});

test('stripEdits: edit fences become placeholders, prose stays', () => {
  const text = `Fix A:\n${fence('src/a.js', block('x', 'y'))}\nand B\n${fence('b.md', block('p', 'q'), '~~~')}\nend`;
  assert.equal(stripEdits(text), 'Fix A:\n[edit: src/a.js]\nand B\n[edit: b.md]\nend');
});

test('stripEdits: an unclosed edit fence (still streaming) is replaced too; normal code stays', () => {
  assert.equal(stripEdits(`see\n${F}edit path=a.txt\n<<<<<<< SEARCH\npartial`), 'see\n[edit: a.txt]');
  assert.equal(stripEdits(`${F}js\nlet x = 1;\n${F}`), `${F}js\nlet x = 1;\n${F}`);
  assert.equal(stripEdits(undefined), '');
});

test('summarize: counts lines of search and replace over all blocks', () => {
  const s = summarize({ path: 'a.js', blocks: [
    { search: 'a\nb', replace: 'x\ny\nz' },
    { search: '', replace: 'new\n' },
  ] });
  assert.deepEqual(s, { path: 'a.js', added: 4, removed: 2 });
});

test("parseStreamingEdit: detects in-progress SEARCH and REPLACE streaming live", () => {
  assert.equal(parseStreamingEdit("Just talking about code"), null);
  const s1 = parseStreamingEdit("Updating app.js:\n```edit path=app.js\n<<<<<<< SEARCH\nconst a = 1;\n=======\nconst a = 2;\nconst b = 3;");
  assert.equal(s1.path, "app.js");
  assert.equal(s1.phase, "writing");
  assert.equal(s1.search, "const a = 1;");
  assert.equal(s1.replace, "const a = 2;\nconst b = 3;");
  // Once fence closes, returns null
  assert.equal(parseStreamingEdit("Updating:\n```edit path=app.js\n<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE\n```"), null);
});
