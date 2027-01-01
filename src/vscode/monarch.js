// Colours in VS Code's editor when no extension brings a grammar for a language. The extension engine is VS Code's
// server, which leaves out the extensions that only add grammars (JavaScript, Python, C++ ...), so without this every
// file opens as plain text in one colour. Kiln lends VS Code the tokenizers its own editor uses (monaco-editor's and
// ../languages/grammars), coloured by the theme VS Code shows. A language that an installed extension colours keeps
// that extension's grammar. Pure parts are tested in monarch.test.js.
import { LANGUAGES, GRAMMARS } from '../languages/registry.js';

// Monaco's token names that VS Code's themes have no rule for, and the TextMate scope each stands for. A token is
// looked up by its mapped scope first, then as it is (keyword.python matches a theme's `keyword` rule).
const SCOPES = [
  ['keyword.flow', 'keyword.control'], ['number', 'constant.numeric'], ['type.identifier', 'entity.name.type'],
  ['type', 'entity.name.type'], ['tag', 'entity.name.tag'], ['metatag', 'entity.name.tag'], ['attribute.name', 'entity.other.attribute-name'],
  ['attribute.value', 'string'], ['regexp', 'string.regexp'], ['string.escape', 'constant.character.escape'],
  ['string.key', 'support.type.property-name'], ['key', 'support.type.property-name'], ['annotation', 'entity.name.function'],
  ['predefined', 'support.function'], ['variable.predefined', 'variable.language'], ['constant', 'constant.language'],
  ['identifier', 'variable'], ['delimiter', 'punctuation'], ['operator', 'keyword.operator'],
];
export function scopesFor(token) {
  const hit = SCOPES.find(([m]) => token === m || token.startsWith(m + '.'));
  return hit ? [[hit[1] + token.slice(hit[0].length)], [token]] : [[token]];
}

// VS Code's token encoding (vs/editor/common/encodedTokenAttributes).
const TOKEN_TYPE_OFFSET = 8, FONT_STYLE_OFFSET = 11, FOREGROUND_OFFSET = 15;
const standardType = (t) => { const m = /\b(comment|string|regex|regexp)\b/.exec(t); return !m ? 0 : m[1] === 'comment' ? 1 : m[1] === 'string' ? 2 : 3; };

// What monaco's tokenizer asks of the theme (TokenTheme.match): a token's colour, font style and kind, as one number.
// theme: VS Code's colour theme (ColorThemeData), which has resolveScopes and its colour index but no tokenTheme.
export function tokenThemeFor(theme) {
  const cache = new Map();
  return {
    match(languageId, token) {
      let m = cache.get(token);
      if (m === undefined) {
        const style = theme.resolveScopes(scopesFor(token));
        const fg = style?.foreground ? theme.getTokenColorIndex().get(style.foreground) || 1 : 1; // 1: the default colour
        const font = (style?.italic ? 1 : 0) | (style?.bold ? 2 : 0) | (style?.underline ? 4 : 0) | (style?.strikethrough ? 8 : 0);
        m = ((fg << FOREGROUND_OFFSET) | (font << FONT_STYLE_OFFSET) | (standardType(token) << TOKEN_TYPE_OFFSET)) >>> 0;
        cache.set(token, m);
      }
      return (m | languageId) >>> 0;
    },
  };
}

// Monaco's tokenizer reads getColorTheme().tokenTheme, which VS Code's themes lack. Each theme gets one, built once
// per colour index (a settings change that recolours the theme makes a new index).
export function lendTokenTheme(theme) {
  const proto = Object.getPrototypeOf(theme);
  if (!proto || 'tokenTheme' in proto || typeof theme.resolveScopes !== 'function') return false;
  const made = new WeakMap();
  Object.defineProperty(proto, 'tokenTheme', {
    configurable: true,
    get() {
      const index = this.getTokenColorIndex();
      let t = made.get(index);
      if (!t) made.set(index, (t = tokenThemeFor(this)));
      return t;
    },
  });
  return true;
}

// Which of Kiln's languages VS Code gets, and how. known: [{ id, extensions }] VS Code already has. colored: ids an
// extension's grammar colours. tokenizers: ids with a monaco tokenizer. -> [{ row, register, tokens }]
export function plan(rows, known, colored, tokenizers) {
  const claimed = new Set(known.flatMap((l) => (l.extensions ?? []).map((e) => e.toLowerCase())));
  const ids = new Set(known.map((l) => l.id));
  const out = [];
  for (const row of rows) {
    const has = ids.has(row.id);
    // A language VS Code does not know, whose file types another language already has, would take them over.
    if (!has && row.extensions.some((e) => claimed.has(e.toLowerCase()))) continue;
    const tokens = !colored.has(row.id) && tokenizers.has(row.id);
    if (!has || tokens) out.push({ row, register: !has, tokens });
  }
  return out;
}

// monaco: VS Code's editor API. extensions: the extension service's descriptions. loaders: virtual:kiln-monarch.
export function lendLanguages(monaco, extensions, loaders) {
  loaders = { json: loaders.javascript, ...loaders }; // monaco colours JSON in a worker, not with a tokenizer; JavaScript's does it well enough
  if (!loaders.json) delete loaders.json;
  const colored = new Set(extensions.flatMap((e) => (e.contributes?.grammars ?? []).map((g) => g.language).filter(Boolean)));
  const custom = new Map(GRAMMARS.map((g) => [g.id, g]));
  const tokenizers = new Set([...Object.keys(loaders), ...custom.keys()]);
  const todo = plan(LANGUAGES, monaco.languages.getLanguages(), colored, tokenizers);
  for (const { row, register, tokens } of todo) {
    if (register) monaco.languages.register({ id: row.id, extensions: row.extensions, filenames: row.filenames, aliases: [row.name] });
    if (!tokens) continue;
    const g = custom.get(row.id);
    const load = g ? () => Promise.resolve(g) : loaders[row.id];
    // A thenable that loads only when a file in this language opens.
    const later = { then: (ok, fail) => load().then((m) => { if (register && m.conf) monaco.languages.setLanguageConfiguration(row.id, m.conf); return m.language; }).then(ok, fail) };
    monaco.languages.setMonarchTokensProvider(row.id, later);
  }
  return todo.length;
}
