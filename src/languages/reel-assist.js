// Reel editing help: tag and attribute completion, value completion, snippets and hover text, from the Reel tag schema
// (reel-tags.json and reel-snippets.json: copies of reel/editor at 93dcc7e, refresh them when Reel adds a tag). The logic
// follows reel/editor/lib.js; the pure part is here so node:test can run it, and registerReelAssist wires it to Monaco.
import data from './reel-tags.json' with { type: 'json' };
import snippets from './reel-snippets.json' with { type: 'json' };

const required = (k) => k.endsWith('!');
const bare = (k) => k.replace(/!$/, '');
const attrsOf = (tag) => data.tags[tag]?.attrs ?? {};

// Components defined in the file: <component name="x" props="a,b">.
export function componentsIn(text) {
  const out = {};
  for (const m of text.matchAll(/<component\b[^>]*\bname="([^"]+)"[^>]*>/g)) {
    const props = /\bprops="([^"]*)"/.exec(m[0])?.[1] ?? '';
    out[m[1]] = props.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return out;
}

// What is at the offset: { kind: 'tag'|'attr'|'value'|'none', tag, attr, prefix }. prefix is the text the completion replaces.
export function contextAt(text, offset) {
  const lt = text.lastIndexOf('<', offset - 1);
  if (lt < 0 || text[lt + 1] === '/' || text.startsWith('<!--', lt)) return { kind: 'none' };
  const inside = text.slice(lt + 1, offset);
  let quoted = false; // a > outside quotes means the tag is already closed
  for (const ch of inside) {
    if (ch === '"') quoted = !quoted;
    else if (ch === '>' && !quoted) return { kind: 'none' };
  }
  if (!/\s/.test(inside)) return { kind: 'tag', prefix: inside };
  const tag = /^[\w-]+/.exec(inside)?.[0];
  const open = /([\w:-]+)\s*=\s*"([^"]*)$/.exec(inside); // inside an open "..." value
  if (open) return { kind: 'value', tag, attr: open[1], prefix: open[2] };
  return { kind: 'attr', tag, prefix: /[\w:-]*$/.exec(inside)[0] };
}

// [{ label, detail, kind, insert?, prefix }]. kind: tag | attr | value | snippet.
export function completionsAt(text, offset) {
  const ctx = contextAt(text, offset);
  const comps = componentsIn(text);
  if (ctx.kind === 'tag') {
    return [
      ...Object.entries(data.tags).map(([label, t]) => ({ label, detail: t.doc, kind: 'tag', prefix: ctx.prefix })),
      ...Object.keys(comps).map((label) => ({ label, detail: 'component in this file', kind: 'tag', prefix: ctx.prefix })),
      ...Object.entries(snippets).map(([label, s]) => ({ label, detail: s.description, kind: 'snippet', insert: s.body.join('\n').replace(/^</, ''), filter: s.prefix, prefix: ctx.prefix })),
    ];
  }
  if (ctx.kind === 'attr') {
    const known = data.tags[ctx.tag] ? attrsOf(ctx.tag) : Object.fromEntries((comps[ctx.tag] ?? []).map((p) => [p, 'component prop']));
    const have = new Set([...text.slice(text.lastIndexOf('<', offset - 1), offset).matchAll(/\s([\w:-]+)\s*=/g)].map((m) => m[1]));
    return [
      ...Object.entries(known).map(([k, doc]) => ({ label: bare(k), detail: (required(k) ? '(required) ' : '') + doc, kind: 'attr', insert: `${bare(k)}="$1"`, prefix: ctx.prefix })),
      ...Object.entries(data.common).filter(([k]) => k !== 'data-*').map(([label, detail]) => ({ label, detail, kind: 'attr', insert: `${label}="$1"`, prefix: ctx.prefix })),
    ].filter((c) => !have.has(c.label));
  }
  // values are keyed "tag.attr" (mesh.shape, beat.pos); a common attribute like split has no tag part
  if (ctx.kind === 'value') return (data.values[`${ctx.tag}.${ctx.attr}`] ?? data.values[ctx.attr] ?? []).map((label) => ({ label, kind: 'value', prefix: ctx.prefix }));
  return [];
}

// Hover text (markdown) for the word at the offset, or null.
export function hoverAt(text, offset) {
  const left = /[\w-]*$/.exec(text.slice(0, offset))[0];
  const right = /^[\w-]*/.exec(text.slice(offset))[0];
  const word = left + right;
  if (!word) return null;
  if (/<$/.test(text.slice(0, offset - left.length))) {
    const t = data.tags[word];
    // A code span: markdown would read a bare <tag> as HTML and drop it.
    if (t) return `\`<${word}>\`: ${t.doc}`;
    return componentsIn(text)[word] ? `\`<${word}>\`: component in this file` : null;
  }
  const ctx = contextAt(text, offset);
  if (ctx.kind === 'attr' || ctx.kind === 'value') {
    const doc = Object.entries(attrsOf(ctx.tag)).find(([k]) => bare(k) === word)?.[1] ?? data.common[word];
    if (doc) return `**${word}**: ${doc}`;
  }
  return null;
}

// Monaco: completion and hover for the reel language. Called once, next to registerLanguages.
export function registerReelAssist(monaco) {
  const K = monaco.languages.CompletionItemKind;
  const kinds = { tag: K.Class, attr: K.Property, value: K.Value, snippet: K.Snippet };
  monaco.languages.registerCompletionItemProvider('reel', {
    triggerCharacters: ['<', ' ', '"'],
    provideCompletionItems(model, position) {
      const offset = model.getOffsetAt(position);
      const text = model.getValue();
      const items = completionsAt(text, offset);
      const prefix = items[0]?.prefix ?? '';
      const range = new monaco.Range(position.lineNumber, position.column - prefix.length, position.lineNumber, position.column);
      return {
        suggestions: items.map((c) => ({
          label: c.label,
          kind: kinds[c.kind],
          detail: c.detail,
          insertText: c.insert ?? c.label,
          insertTextRules: c.kind === 'snippet' || c.insert?.includes('$1') ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
          filterText: c.filter,
          range,
        })),
      };
    },
  });
  monaco.languages.registerHoverProvider('reel', {
    provideHover(model, position) {
      const contents = hoverAt(model.getValue(), model.getOffsetAt(position));
      return contents ? { contents: [{ value: contents }] } : null;
    },
  });
}
