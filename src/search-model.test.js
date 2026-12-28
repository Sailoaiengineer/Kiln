import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMatcher, findInText, previewOf, pathMatches, filterPath, searchFiles, replaceInText, changeSpan } from './search-model.js';

test('buildMatcher: plain text is case-insensitive unless Match Case is on, and escapes regex characters', () => {
  assert.equal(buildMatcher('Foo').re.flags, 'gi');
  assert.equal(buildMatcher('Foo', { matchCase: true }).re.flags, 'g');
  assert.equal(buildMatcher('a.b').re.test('axb'), false); // "." is literal
  assert.equal(buildMatcher('').re, null);
  assert.equal(buildMatcher('').error, '');
});

test('buildMatcher: whole word only matches standalone words', () => {
  const { re } = buildMatcher('cat', { wholeWord: true });
  assert.deepEqual(findInText('cat concat cat_x cat', re).map((m) => m.col), [1, 18]);
});

test('buildMatcher: regex mode uses the pattern, and an invalid pattern reports an error inline', () => {
  const ok = buildMatcher('l+', { regex: true });
  assert.equal(findInText('hello', ok.re)[0].len, 2);
  const bad = buildMatcher('(', { regex: true });
  assert.equal(bad.re, null);
  assert.match(bad.error, /Unterminated|Invalid|group/i);
});

test('findInText: reports 1-based line and column in reading order, skips empty matches', () => {
  const hits = findInText('ab\nxab ab\nnothing', buildMatcher('ab').re);
  assert.deepEqual(hits.map(({ line, col, len }) => [line, col, len]), [[1, 1, 2], [2, 2, 2], [2, 5, 2]]);
  assert.equal(findInText('abc', buildMatcher('x*', { regex: true }).re).length, 0);
});

test('previewOf: trims leading indentation and keeps the hit intact', () => {
  assert.deepEqual(previewOf('    const x = 1;', 15, 1), { pre: 'const x = ', hit: '1', post: ';' });
  const long = 'a'.repeat(40) + 'NEEDLE' + 'b'.repeat(5);
  const p = previewOf(long, 41, 6);
  assert.equal(p.hit, 'NEEDLE');
  assert.equal(p.pre.startsWith('…'), true);
});

test('pathMatches: bare patterns match any segment, slash patterns match from the root', () => {
  assert.equal(pathMatches('src/a/b.js', '*.js'), true);
  assert.equal(pathMatches('src/a/b.js', 'a'), true);
  assert.equal(pathMatches('src/a/b.js', 'src/*.js'), false);
  assert.equal(pathMatches('src/a.js', 'src/*.js'), true);
  assert.equal(pathMatches('src/a/b.js', 'src'), true);
  assert.equal(pathMatches('src/a/b.js', 'x, src/a/**'), true);
  assert.equal(pathMatches('docs/readme.md', ''), false);
});

test('filterPath: empty include means all files, exclude wins', () => {
  assert.equal(filterPath('a.js', {}), true);
  assert.equal(filterPath('a.js', { include: '*.ts' }), false);
  assert.equal(filterPath('node_modules/x.js', { exclude: 'node_modules' }), false);
  assert.equal(filterPath('src/a.js', { include: '*.js', exclude: 'src' }), false);
});

test('searchFiles: groups hits by file and applies include and exclude', () => {
  const entries = [['a.js', 'todo\nTODO'], ['b.md', 'todo'], ['c.js', 'none']];
  const r = searchFiles(entries, 'todo', { include: '*.js' });
  assert.equal(r.error, '');
  assert.deepEqual(r.files.map((f) => [f.path, f.matches.length]), [['a.js', 2]]);
  assert.equal(searchFiles(entries, 'todo', { exclude: '*.js' }).files.length, 1);
  assert.deepEqual(searchFiles(entries, '', {}).files, []);
  const bad = searchFiles(entries, '[', { regex: true });
  assert.equal(bad.files.length, 0);
  assert.ok(bad.error.length > 0);
});

test('replaceInText: literal replacement is inserted as typed, regex mode expands groups', () => {
  assert.equal(replaceInText('Foo foo', 'foo', {}, '$1'), '$1 $1');
  assert.equal(replaceInText('x=1 y=2', '(\\w)=(\\d)', { regex: true }, '$2=$1'), '1=x 2=y');
  assert.equal(replaceInText('keep', '', {}, 'z'), 'keep');
});

test('changeSpan: one span that turns a into b, leaving the untouched ends alone', () => {
  const cases = [['hello world', 'hello there'], ['abc', 'abc'], ['', 'new'], ['old', ''], ['aXbXc', 'abc']];
  for (const [a, b] of cases) {
    const { start, del, ins } = changeSpan(a, b);
    assert.equal(a.slice(0, start) + ins + a.slice(start + del), b);
  }
  assert.deepEqual(changeSpan('hello world', 'hello there'), { start: 6, del: 5, ins: 'there' });
});

test('replaceInText changes exactly the matches the search listed', () => {
  const re = { regex: true };
  assert.equal(replaceInText('abc\nxyz\n', 'x*', re, '-'), 'abc\n-yz\n'); // empty matches are skipped
  assert.equal(replaceInText('foo 1\nfoo 2\n', '^foo', re, 'bar'), 'bar 1\nbar 2\n');
  assert.equal(replaceInText('a;\r\nb;\r\n', ';$', re, ''), 'a\r\nb\r\n');
  assert.equal(replaceInText('ab', '(a)(?<n>b)', re, '$2$1$$$&$<n>$3'), 'ba$abb$3');
  assert.equal(findInText('a;\r\nb;\r\n', buildMatcher(';$', re).re).length, 2);
  assert.equal(findInText('café caf', buildMatcher('caf', { wholeWord: true }).re).length, 1);
});
