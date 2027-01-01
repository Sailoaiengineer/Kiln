import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scopesFor, tokenThemeFor, lendTokenTheme, plan, lendLanguages } from './monarch.js';
import { parseRegister, rewriteDefinition, definitionsDir, kilnMonarch } from '../../vite.monarch.js';

test('monaco token names are looked up by the TextMate scope themes colour, then as they are', () => {
  assert.deepEqual(scopesFor('number.float.python'), [['constant.numeric.float.python'], ['number.float.python']]);
  assert.deepEqual(scopesFor('keyword.flow.js'), [['keyword.control.js'], ['keyword.flow.js']]);
  assert.deepEqual(scopesFor('keyword.python'), [['keyword.python']]);
  assert.deepEqual(scopesFor('type.identifier.java'), [['entity.name.type.java'], ['type.identifier.java']]);
  assert.deepEqual(scopesFor('typeface'), [['typeface']], 'only whole parts match');
});

// A stand-in for VS Code's ColorThemeData: rules by scope prefix, colour ids in order.
function fakeTheme(rules) {
  const ids = new Map([['#d4d4d4', 1]]);
  for (const r of Object.values(rules)) if (r.foreground && !ids.has(r.foreground)) ids.set(r.foreground, ids.size + 1);
  return {
    resolveScopes(probes) {
      for (const [scope] of probes) {
        const key = Object.keys(rules).filter((k) => scope === k || scope.startsWith(k + '.')).sort((a, b) => b.length - a.length)[0];
        if (key) return rules[key];
      }
      return undefined;
    },
    getTokenColorIndex() { return this.index ??= { get: (c) => ids.get(c) ?? 0 }; },
  };
}

test("a monaco tokenizer gets the theme's colour, font style and token kind for each token", () => {
  const theme = fakeTheme({ 'constant.numeric': { foreground: '#b5cea8' }, comment: { foreground: '#6a9955', italic: true }, string: { foreground: '#ce9178' } });
  const t = tokenThemeFor(theme);
  const fg = (m) => (m >>> 15) & 0x1ff, font = (m) => (m >>> 11) & 0xf, kind = (m) => (m >>> 8) & 3, lang = (m) => m & 0xff;
  const num = t.match(7, 'number.python');
  assert.equal(fg(num), 2); assert.equal(lang(num), 7); assert.equal(kind(num), 0);
  const c = t.match(3, 'comment.python');
  assert.equal(fg(c), 3); assert.equal(font(c), 1); assert.equal(kind(c), 1);
  assert.equal(kind(t.match(3, 'string.quote.python')), 2);
  assert.equal(fg(t.match(3, 'identifier.python')), 1, 'no rule: the default colour, not colour 0');
});

test('every VS Code theme gets a tokenTheme, rebuilt when its colours change', () => {
  class Theme {}
  Object.assign(Theme.prototype, fakeTheme({ keyword: { foreground: '#569cd6' } }));
  const a = new Theme();
  assert.equal(lendTokenTheme(a), true);
  assert.equal(lendTokenTheme(a), false, 'once is enough');
  const first = a.tokenTheme;
  assert.equal(a.tokenTheme, first);
  a.index = null; // the theme's colours changed
  assert.notEqual(a.tokenTheme, first);
  assert.ok(new Theme().tokenTheme.match(1, 'keyword.x'));
});

test('Kiln lends a language only where VS Code has no grammar, and never takes over file types', () => {
  const rows = [
    { id: 'python', extensions: ['.py'] },
    { id: 'shell', extensions: ['.sh'] },
    { id: 'typescript', extensions: ['.ts'] },
    { id: 'json', extensions: ['.json'] },
  ];
  const known = [{ id: 'shellscript', extensions: ['.sh'] }, { id: 'typescript', extensions: ['.ts'] }, { id: 'plaintext', extensions: ['.txt'] }];
  const out = plan(rows, known, new Set(['typescript']), new Set(['python', 'shell', 'typescript']));
  assert.deepEqual(out.map((o) => [o.row.id, o.register, o.tokens]), [['python', true, true], ['json', true, false]]);
  // Known to VS Code but uncoloured (a language extension with no grammar): only the tokenizer.
  assert.deepEqual(plan([rows[0]], [{ id: 'python', extensions: ['.py'] }], new Set(), new Set(['python'])).map((o) => [o.register, o.tokens]), [[false, true]]);
});

test('lendLanguages registers languages and loads a tokenizer only when asked', async () => {
  const calls = [];
  let loaded = 0;
  const monaco = { languages: {
    getLanguages: () => [{ id: 'plaintext', extensions: ['.txt'] }],
    register: (l) => calls.push(['register', l.id]),
    setLanguageConfiguration: (id) => calls.push(['conf', id]),
    setMonarchTokensProvider: (id, def) => calls.push(['tokens', id, def]),
  } };
  const n = lendLanguages(monaco, [], { python: async () => { loaded++; return { conf: {}, language: { tokenizer: { root: [] } } }; } });
  assert.ok(n > 50, 'all of Kiln\'s languages');
  assert.ok(calls.some((c) => c[0] === 'register' && c[1] === 'python'));
  assert.ok(calls.some((c) => c[0] === 'tokens' && c[1] === 'haskell'), "Kiln's own grammars too");
  assert.equal(loaded, 0);
  const py = calls.find((c) => c[0] === 'tokens' && c[1] === 'python')[2];
  assert.deepEqual(await py, { tokenizer: { root: [] } });
  assert.equal(loaded, 1);
  assert.ok(calls.some((c) => c[0] === 'conf' && c[1] === 'python'));
  // A grammar from an installed extension wins.
  calls.length = 0;
  lendLanguages(monaco, [{ contributes: { grammars: [{ language: 'python' }] } }], { python: async () => ({}) });
  assert.ok(!calls.some((c) => c[0] === 'tokens' && c[1] === 'python'));
});

test("the build lists monaco-editor's tokenizers and points them at VS Code's editor API", () => {
  assert.deepEqual(parseRegister(readFileSync(join(definitionsDir(), 'cpp', 'register.js'), 'utf8')), [{ id: 'c', file: 'cpp.js' }, { id: 'cpp', file: 'cpp.js' }]);
  assert.deepEqual(parseRegister(readFileSync(join(definitionsDir(), 'freemarker2', 'register.js'), 'utf8')), [], 'variants of one file are left out');
  const js = rewriteDefinition("import { conf as c } from '../typescript/typescript.js';\nimport { languages } from '../../../editor/editor.api.js';\n", '/m/defs/javascript');
  assert.match(js, /from '\/m\/defs\/typescript\/typescript\.js\?kiln-vs'/);
  assert.match(js, /from '@codingame\/monaco-vscode-editor-api'/);
  const list = kilnMonarch.load('\0virtual:kiln-monarch');
  for (const id of ['python', 'javascript', 'typescript', 'cpp', 'java', 'rust', 'go', 'shell', 'yaml']) assert.match(list, new RegExp(`"${id}": \\(\\) => import\\(".*\\?kiln-vs"\\)`));
  const py = kilnMonarch.load(join(definitionsDir(), 'python', 'python.js') + '?kiln-vs');
  assert.doesNotMatch(py, /editor\.api/);
});
