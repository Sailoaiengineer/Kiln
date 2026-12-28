import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { toMonacoTheme, cssVars, mergeThemes } from './theme-convert.js';
import { toLanguageConfiguration, parseSnippets, monacoLang } from './contrib.js';
import { createTextmate, tokenName } from './textmate.js';
import { parseJsonc } from '../../server/lib/jsonc.js';

test('parseJsonc reads comments and trailing commas, and leaves strings alone', () => {
  assert.deepEqual(parseJsonc('// x\n{ "a": "http://x // y", /* z */ "b": [1, 2,], }'), { a: 'http://x // y', b: [1, 2] });
  assert.deepEqual(parseJsonc('{"s": "a,]"}'), { s: 'a,]' });
});

test('a VS Code theme becomes Monaco rules, editor colours and Kiln CSS variables', () => {
  const merged = mergeThemes([
    { colors: { 'sideBar.background': '#111111', 'editor.background': '#000000' }, tokenColors: [{ scope: 'comment', settings: { foreground: '#888888' } }] },
    { colors: { 'editor.background': '#272822', 'button.background': '#abc', 'not.a.colour': 'red' }, tokenColors: [
      { settings: { foreground: '#F8F8F2', background: '#272822' } },
      { scope: ['keyword', 'storage.type'], settings: { foreground: '#F92672', fontStyle: 'italic' } },
      { scope: 'constant.numeric, source.js string', settings: { foreground: '#AE81FF' } },
    ] },
  ]);
  const t = toMonacoTheme(merged, 'vs-dark');
  assert.equal(t.base, 'vs-dark');
  assert.equal(t.colors['editor.background'], '#272822', 'the child theme wins');
  assert.equal(t.colors['button.background'], '#aabbcc');
  assert.ok(!('not.a.colour' in t.colors));
  const rule = (tok) => t.rules.filter((r) => r.token === tok).pop();
  assert.deepEqual(rule('keyword'), { token: 'keyword', foreground: 'F92672', fontStyle: 'italic' });
  assert.equal(rule('string').foreground, 'AE81FF', 'a descendant selector uses its last scope');
  assert.equal(rule('number').foreground, 'AE81FF', 'Monaco\'s short names are coloured from the TextMate scopes');
  assert.equal(rule('comment').foreground, '888888');
  assert.equal(toMonacoTheme({}, 'vs').base, 'vs');
  const css = cssVars(t.colors, 'vs');
  assert.equal(css['--bg-app'], '#272822');
  assert.equal(css['--bg-panel'], '#111111');
  assert.equal(css['--accent'], '#aabbcc');
  assert.equal(css['color-scheme'], 'light');
});

test('language configuration: comments, brackets, pairs and patterns', () => {
  const c = toLanguageConfiguration({
    comments: { lineComment: '%', blockComment: ['\\begin{comment}', '\\end{comment}'] },
    brackets: [['{', '}'], ['[', ']'], ['bad']],
    autoClosingPairs: [['{', '}'], { open: '`', close: "'", notIn: ['string'] }],
    surroundingPairs: [['(', ')']],
    wordPattern: { pattern: '\\\\?[\\w]+', flags: 'u' },
    indentationRules: { increaseIndentPattern: '\\\\begin{', decreaseIndentPattern: '\\\\end{' },
    folding: { markers: { start: '^\\s*%\\s*#?region\\b', end: '^\\s*%\\s*#?endregion\\b' } },
    onEnterRules: [{ beforeText: '^\\s*\\\\item', action: { indent: 'none', appendText: '\\item ' } }, { beforeText: '(?<=x' }],
  });
  assert.deepEqual(c.comments, { lineComment: '%', blockComment: ['\\begin{comment}', '\\end{comment}'] });
  assert.deepEqual(c.brackets, [['{', '}'], ['[', ']']]);
  assert.deepEqual(c.autoClosingPairs, [{ open: '{', close: '}' }, { open: '`', close: "'", notIn: ['string'] }]);
  assert.ok(c.wordPattern.global && c.wordPattern.test('\\section'));
  assert.ok(c.indentationRules.increaseIndentPattern.test('\\begin{itemize}'));
  assert.ok(c.folding.markers.start.test('% region'));
  assert.equal(c.onEnterRules.length, 1, 'a pattern JavaScript cannot read is left out');
  assert.deepEqual(c.onEnterRules[0].action, { indentAction: 0, appendText: '\\item ' });
});

test('snippets: prefixes, bodies, scopes and groups', () => {
  const s = parseSnippets({
    'Print to console': { prefix: 'log', body: ["console.log('$1');", '$2'], description: 'Log output' },
    'For loop': { prefix: ['for', 'loop'], body: 'for (;;) {}', scope: 'javascript,typescriptreact' },
    group: { Inner: { prefix: 'in', body: 'inner' } },
    broken: { prefix: 'x' },
  });
  assert.deepEqual(s.map((x) => [x.name, x.prefixes, x.languages]), [['Print to console', ['log'], null], ['For loop', ['for', 'loop'], ['javascript', 'typescript']], ['Inner', ['in'], null]]);
  assert.equal(s[0].body, "console.log('$1');\n$2");
  assert.equal(monacoLang('shellscript'), 'shell');
});

test('TextMate grammars tokenize with Oniguruma, and tokens take a useful scope', async () => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('vscode-oniguruma/release/onig.wasm'));
  const grammar = {
    scopeName: 'source.demo', patterns: [
      { name: 'comment.line.demo', match: '#.*$' },
      { name: 'string.quoted.double.demo', begin: '"', end: '"', beginCaptures: { 0: { name: 'punctuation.definition.string.begin.demo' } }, endCaptures: { 0: { name: 'punctuation.definition.string.end.demo' } } },
      { name: 'keyword.control.demo', match: '\\b(if|else)\\b' },
    ],
  };
  const tm = createTextmate({ loadWasm: () => wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength), grammars: [{ scopeName: 'source.demo', path: 'demo.tmLanguage.json', injectTo: [], read: async () => JSON.stringify(grammar) }] });
  const p = await tm.provider('source.demo');
  let st = p.getInitialState();
  const r1 = p.tokenize('if "a # b" # note', st);
  assert.deepEqual(r1.tokens.map((t) => [t.startIndex, t.scopes]), [[0, 'keyword.control.demo'], [2, ''], [3, 'string.quoted.double.demo'], [10, ''], [11, 'comment.line.demo']]);
  st = p.tokenize('"open', st).endState;
  assert.equal(p.tokenize('still" else', st).tokens[0].scopes, 'string.quoted.double.demo', 'state carries over to the next line');
  assert.equal(tokenName(['source.x', 'meta.block.x', 'string.quoted.x', 'punctuation.definition.string.begin.x']), 'string.quoted.x');
  await assert.rejects(tm.provider('source.none'), /No grammar/);
});
