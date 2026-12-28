// Pure converters from VS Code extension files to what Monaco takes: language settings and snippets.

// VS Code language ids that Monaco names differently.
const LANG_ALIAS = { shellscript: 'shell', javascriptreact: 'javascript', typescriptreact: 'typescript', jsonc: 'json', 'objective-c': 'objective-c', dockercompose: 'yaml' };
export const monacoLang = (id) => LANG_ALIAS[id] ?? id;

const rx = (v) => {
  if (!v) return undefined;
  try {
    if (typeof v === 'string') return new RegExp(v);
    if (typeof v.pattern === 'string') return new RegExp(v.pattern, (v.flags ?? '').replace(/[^gimsuy]/g, ''));
  } catch { /* a pattern JavaScript can't read (Oniguruma only): leave it out */ }
  return undefined;
};
const pairs = (list) => (Array.isArray(list) ? list : []).map((p) => {
  if (Array.isArray(p) && p.length === 2) return { open: String(p[0]), close: String(p[1]) };
  if (p && typeof p.open === 'string' && typeof p.close === 'string') return { open: p.open, close: p.close, ...(Array.isArray(p.notIn) ? { notIn: p.notIn } : {}) };
  return null;
}).filter(Boolean);

// language-configuration.json -> monaco.languages.LanguageConfiguration. indentAction names follow Monaco's enum.
const INDENT = { none: 0, indent: 1, indentOutdent: 2, outdent: 3 };
export function toLanguageConfiguration(c) {
  if (!c || typeof c !== 'object') return {};
  const out = {};
  if (c.comments) {
    out.comments = {};
    if (typeof c.comments.lineComment === 'string') out.comments.lineComment = c.comments.lineComment;
    if (Array.isArray(c.comments.blockComment) && c.comments.blockComment.length === 2) out.comments.blockComment = c.comments.blockComment.map(String);
  }
  if (Array.isArray(c.brackets)) out.brackets = c.brackets.filter((b) => Array.isArray(b) && b.length === 2).map((b) => [String(b[0]), String(b[1])]);
  if (c.autoClosingPairs) out.autoClosingPairs = pairs(c.autoClosingPairs);
  if (c.surroundingPairs) out.surroundingPairs = pairs(c.surroundingPairs);
  const word = rx(c.wordPattern);
  if (word) out.wordPattern = new RegExp(word.source, word.flags.includes('g') ? word.flags : word.flags + 'g');
  if (c.indentationRules) {
    const r = {};
    for (const k of ['increaseIndentPattern', 'decreaseIndentPattern', 'indentNextLinePattern', 'unIndentedLinePattern']) {
      const v = rx(c.indentationRules[k]); if (v) r[k] = v;
    }
    if (r.increaseIndentPattern && r.decreaseIndentPattern) out.indentationRules = r;
  }
  const start = rx(c.folding?.markers?.start), end = rx(c.folding?.markers?.end);
  if (start && end) out.folding = { markers: { start, end }, ...(typeof c.folding.offSide === 'boolean' ? { offSide: c.folding.offSide } : {}) };
  if (Array.isArray(c.onEnterRules)) {
    out.onEnterRules = c.onEnterRules.map((r) => {
      const beforeText = rx(r?.beforeText);
      if (!beforeText) return null;
      const a = r.action ?? {};
      const action = { indentAction: INDENT[a.indent] ?? 0 };
      if (typeof a.appendText === 'string') action.appendText = a.appendText;
      if (typeof a.removeText === 'number') action.removeText = a.removeText;
      const rule = { beforeText, action };
      const after = rx(r.afterText), prev = rx(r.previousLineText);
      if (after) rule.afterText = after;
      if (prev) rule.previousLineText = prev;
      return rule;
    }).filter(Boolean);
  }
  return out;
}

// A snippets file -> [{ name, prefixes, body, description, languages }]. `languages` null means the contribution's language
// (or every language). Each snippet may name its own with "scope": "javascript,typescript".
export function parseSnippets(json) {
  const out = [];
  const walk = (obj) => {
    for (const [name, s] of Object.entries(obj ?? {})) {
      if (!s || typeof s !== 'object') continue;
      if (!('body' in s) && !('prefix' in s)) { walk(s); continue; } // grouped snippets
      const prefixes = (Array.isArray(s.prefix) ? s.prefix : [s.prefix]).filter((p) => typeof p === 'string' && p);
      const body = Array.isArray(s.body) ? s.body.join('\n') : typeof s.body === 'string' ? s.body : '';
      if (!prefixes.length || !body) continue;
      const languages = typeof s.scope === 'string' ? s.scope.split(',').map((x) => monacoLang(x.trim())).filter(Boolean) : null;
      const description = Array.isArray(s.description) ? s.description.join('\n') : typeof s.description === 'string' ? s.description : '';
      out.push({ name, prefixes, body, description, languages });
    }
  };
  walk(json);
  return out;
}
